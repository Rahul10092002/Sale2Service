import axios from "axios";
import MessageLog from "../models/MessageLog.js";
import mongoose from "mongoose";
import { getWhatsAppPolicy, skippedWhatsApp, isReminderMessage } from '../services/whatsappPolicyService.js';

export const sendWhatsappMessageViaMSG91 = async ({
  templateName,
  to,
  components = [],
  media = null,
  languageCode = "hi",
  // optional metadata for logging
  hospitalId = null,
  campaignName = null,
  userName = null,
  messageType = null,
  buttons = [],
  shopId = null,
  reminder = false,
}) => {
  const permission = await getWhatsAppPolicy(shopId || hospitalId, reminder || isReminderMessage(templateName, messageType));
  if (!permission.allowed) return skippedWhatsApp(permission);
  // helper: safe decrypt (no-op for plaintext, placeholder for real decryption)
  const safeDecrypt = (val) => {
    try {
      // implement decryption if needed; for now return as-is
      return val;
    } catch (e) {
      return val;
    }
  };

  const normalizePhone = (raw) => {
    if (!raw) return raw;
    let p = String(raw).trim();
    // remove non-digits and plus
    p = p.replace(/[^\d+]/g, "");
    // if starts with 0, strip it
    if (/^0+/.test(p)) {
      p = p.replace(/^0+/, "");
    }
    // add default country code if length == 10
    if (!p.startsWith("+") && p.length === 10) {
      p = "+91" + p;
    }
    // ensure plus sign
    if (!p.startsWith("+")) p = "+" + p;
    return p;
  };

  // validate endpoint URL early to avoid axios "Invalid URL"
  try {
    // eslint-disable-next-line no-new
    new URL(process.env.MSG91_API_ENDPOINT);
  } catch (urlErr) {
    console.error(
      "MSG91 WhatsApp Error: MSG91_API_ENDPOINT is missing or invalid",
      process.env.MSG91_API_ENDPOINT,
    );
    return null;
  }

  try {
    // Build component payload as MSG91 expects simple indexed body_x fields
    const componentPayload = {};

    // If components is an object (variables), convert to array of values
    const compArray = Array.isArray(components)
      ? components
      : Object.values(components || {});

    // Helper: sanitize parameter text for Meta WhatsApp compliance
    // (Meta forbids newlines, tabs, or 4+ consecutive spaces in template parameters)
    const sanitizeParamText = (val) => {
      if (val == null) return "";
      let str = String(val);
      // Replace newlines and tabs with a single space
      str = str.replace(/[\r\n\t]+/g, " ");
      // Collapse 4 or more consecutive spaces to a single space
      str = str.replace(/ {4,}/g, " ");
      return str.trim();
    };

    // Decrypt and sanitize components
    const decryptedComponents = compArray.map((c) => safeDecrypt(c));

    decryptedComponents.forEach((value, index) => {
      componentPayload[`body_${index + 1}`] = {
        type: "text",
        value: sanitizeParamText(value),
      };
    });

    // Add buttons dynamically if provided
    if (buttons && Array.isArray(buttons)) {
      buttons.forEach((btn, index) => {
        const isObj = typeof btn === "object" && btn !== null;
        const btnSubtype = isObj && btn.subtype ? btn.subtype : "url";
        const rawValue = isObj ? btn.value || "" : btn || "";

        componentPayload[`button_${index + 1}`] = {
          subtype: btnSubtype,
          type: "text",
          value: sanitizeParamText(rawValue),
        };
      });
    }

    if (media && media.url) {
      let mediaUrl = String(media.url).trim();
      if (
        mediaUrl.startsWith("/") &&
        process.env.BACKEND_URL &&
        (process.env.BACKEND_URL.startsWith("http://") ||
          process.env.BACKEND_URL.startsWith("https://"))
      ) {
        const base = process.env.BACKEND_URL.replace(/\/$/, "");
        mediaUrl = `${base}${mediaUrl}`;
      }
      componentPayload["header_1"] = {
        type: media.type || "document",
        filename: media.filename || "document.pdf",
        value: mediaUrl,
      };
    }

    const phoneNumber = normalizePhone(to);

    const payload = {
      integrated_number: process.env.MSG91_NUMBER,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        type: "template",
        template: {
          name: templateName,
          language: {
            code: languageCode || "hi",
            policy: "deterministic",
          },
          namespace: process.env.MSG91_NAMESPACE,
          to_and_components: [
            {
              to: [phoneNumber],
              components: componentPayload,
            },
          ],
        },
      },
    };

    const resp = await axios.post(process.env.MSG91_API_ENDPOINT, payload, {
      headers: {
        "Content-Type": "application/json",
        Authkey: process.env.MSG91_AUTHKEY,
      },
      timeout: 15000,
    });

    const respData = resp?.data;

    const successFlag = Boolean(
      respData &&
      (respData.success === true ||
        respData.status === "success" ||
        respData?.hasError === false),
    );

    const status = successFlag ? "success" : "failed";

    // Attempt to create a MessageLog entry only if mongoose connected
    try {
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        await MessageLog.create({
          hospitalId,
          campaignName: campaignName || templateName,
          destination: phoneNumber,
          userName:
            userName ||
            (Array.isArray(decryptedComponents) && decryptedComponents[0]) ||
            "",
          status,
          messageType: messageType || undefined,
          meta: { response: respData },
        });
      } else {
        console.warn("Skipping MessageLog.create: mongoose not connected");
      }
    } catch (logErr) {
      console.error("Failed to create MessageLog for MSG91 response", logErr);
    }

    const isRateLimit =
      /rate limit|spam|131048|too many requests/i.test(JSON.stringify(respData || ""));

    return {
      ...(typeof respData === "object" && respData !== null ? respData : { raw: respData }),
      success: successFlag && !isRateLimit,
      isRateLimit,
    };
  } catch (error) {
    console.error(
      "MSG91 WhatsApp Error:",
      error?.response?.data || error.message,
    );

    const errPayload = error?.response?.data || error.message;
    const isRateLimit =
      error?.response?.status === 429 ||
      /rate limit|spam|131048|too many requests/i.test(JSON.stringify(errPayload || ""));

    // In case of error, attempt to log only if mongoose connected
    try {
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        await MessageLog.create({
          hospitalId: null,
          campaignName: campaignName || templateName,
          destination: to,
          userName:
            userName || (Array.isArray(components) && components[0]) || "",
          status: "error",
          messageType: messageType || undefined,
          meta: { error: errPayload, isRateLimit },
        });
      } else {
        console.warn(
          "Skipping MessageLog.create for error: mongoose not connected",
        );
      }
    } catch (logErr) {
      console.error("Failed to create MessageLog for MSG91 error", logErr);
    }

    return {
      success: false,
      status: "error",
      hasError: true,
      message: typeof errPayload === "string" ? errPayload : JSON.stringify(errPayload),
      error: errPayload,
      isRateLimit,
    };
  }
};

export default sendWhatsappMessageViaMSG91;

/**
 * Send plain text WhatsApp message via MSG91
 * Expects same env vars as template sender
 */
export const sendTextMessageViaMSG91 = async ({
  to,
  message,
  campaignName = "payment_receipt",
  userName = "",
  shopId = null,
  hospitalId = null,
  reminder = false,
}) => {
  const permission = await getWhatsAppPolicy(shopId || hospitalId, reminder);
  if (!permission.allowed) return skippedWhatsApp(permission);
  try {
    const payload = {
      integrated_number: process.env.MSG91_NUMBER,
      content_type: "text",
      payload: {
        messaging_product: "whatsapp",
        to: [to],
        text: {
          body: message,
        },
      },
    };

    const resp = await axios.post(process.env.MSG91_API_ENDPOINT, payload, {
      headers: {
        "Content-Type": "application/json",
        authkey: process.env.MSG91_AUTHKEY,
      },
      timeout: 15000,
    });

    const respData = resp?.data;
    const successFlag = Boolean(
      respData &&
      (respData.success === true ||
        respData.status === "success" ||
        respData?.hasError === false),
    );

    try {
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        await MessageLog.create({
          hospitalId: null,
          campaignName: campaignName || "text_message",
          destination: to,
          userName: userName || "",
          status: successFlag ? "success" : "failed",
          messageType: "text",
          meta: { response: respData, text_body: message },
        });
      }
    } catch (logErr) {
      console.error("Failed to create MessageLog for text message:", logErr);
    }

    return respData;
  } catch (error) {
    console.error(
      "MSG91 text send error:",
      error?.response?.data || error.message,
    );
    try {
      if (mongoose.connection && mongoose.connection.readyState === 1) {
        await MessageLog.create({
          hospitalId: null,
          campaignName: campaignName || "text_message",
          destination: to,
          userName: userName || "",
          status: "error",
          messageType: "text",
          meta: {
            error: error?.response?.data || error.message,
            text_body: message,
          },
        });
      }
    } catch (logErr) {
      console.error(
        "Failed to create MessageLog for text message error:",
        logErr,
      );
    }
    throw error;
  }
};
