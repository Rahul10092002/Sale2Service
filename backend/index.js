import dotenv from "dotenv";
import express from "express";
import cors from "cors";
import { MongoDb } from "./config/mongoose.js";
import { authRouter } from "./routes/auth.js";
import { shopRouter } from "./routes/shop.js";
import { userRouter } from "./routes/user.js";
import { invoiceRouter } from "./routes/invoice.js";
import { customerRouter } from "./routes/customer.js";
import { productRouter } from "./routes/product.js";
import serviceRouter from "./routes/service.js";
import debugRouter from "./routes/debug.js";
import dashboardRouter from "./routes/dashboard.js";
import fileUploadRouter from "./routes/fileUpload.js";
import logsRouter from "./routes/logs.js";
import SchedulerService from "./scheduler/index.js";
import { festivalScheduleRouter } from "./routes/festivalSchedule.js";
import { roleRouter } from "./routes/role.js";
import dealerRouter from "./routes/dealer.js";
import inventoryRouter from "./routes/inventory.js";
import rentalRouter from "./routes/rental.js";
import warrantyRouter from "./routes/warranty.js";
import recycleBinRouter from "./routes/recycleBin.js";
import { webhookRouter } from "./routes/webhook.js";
import diwaliCampaignRouter from "./routes/diwaliCampaign.js";
import { googleContactsRouter } from "./routes/googleContacts.js";
import { startDiwaliCampaignWorker } from "./services/diwaliCampaignService.js";
import { validateEnv } from "./utils/validateEnv.js";

dotenv.config();
validateEnv();

const app = express();



// Middleware
app.use(cors());

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health check
app.get("/", (req, res) => {
  console.log(`[${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}] Health check endpoint hit`);
  res.json({
    success: true,
    message: "Warranty & Sales Management System API",
    version: "1.0.0",
  });
});
app.get("/health", (req, res) => {
  console.log("🏓 External ping hit", new Date().toISOString());
  res.status(200).send("OK");
});
// API Routes
app.use("/v1/auth", authRouter);
app.use("/v1/shop", shopRouter);
app.use("/api/shop", shopRouter);
app.use("/v1/users", userRouter);
app.use("/v1/roles", roleRouter);
app.use("/v1/invoices", invoiceRouter);
app.use("/v1/customers", customerRouter);
app.use("/v1/products", productRouter);
app.use("/v1/dealers", dealerRouter);
app.use("/v1/inventory", inventoryRouter);
app.use("/v1/rentals", rentalRouter);
app.use("/v1/warranty", warrantyRouter);
app.use("/v1/services", serviceRouter);
// Removed unused service plan routes
app.use("/v1/dashboard", dashboardRouter);
app.use("/v1/files", fileUploadRouter);
app.use("/v1/logs", logsRouter);
app.use("/v1/festival-schedule", festivalScheduleRouter);
app.use("/v1/recycle-bin", recycleBinRouter);
app.use("/v1/webhooks", webhookRouter);
app.use("/v1/diwali-campaign", diwaliCampaignRouter);
app.use("/v1/google-contacts", googleContactsRouter);

// Fallback redirect for Google OAuth callback if root path is configured
app.get("/auth/google/callback", (req, res) => {
  const queryStr = new URLSearchParams(req.query).toString();
  res.redirect(`/v1/google-contacts/callback${queryStr ? `?${queryStr}` : ""}`);
});

// Dev-only debug endpoints
app.use("/v1/debug", debugRouter);

app.get("/v1/whatsapp", (req, res) => {
  const { number, message } = req.query;

  if (!number) {
    return res.status(400).send("Number is required");
  }

  const encodedMessage = message
    ? encodeURIComponent(message)
    : "";

  const url = message
    ? `https://wa.me/${number}?text=${encodedMessage}`
    : `https://wa.me/${number}`;

  return res.redirect(url);
});
// 404 Handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
    error_code: "NOT_FOUND",
  });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    success: false,
    message: "Internal server error",
    error_code: "SERVER_ERROR",
  });
});

const mainPort = process.env.PORT || 5000;




// Initialize scheduler and templates on startup
const initializeServices = async () => {
  try {
    // Connect DB AFTER server starts
    await MongoDb();
    startDiwaliCampaignWorker();

    // Start reminder scheduler
    const scheduler = new SchedulerService();
    scheduler.startScheduler();

    console.log("✅ Services initialized successfully");
  } catch (error) {
    console.error("❌ Error initializing services:", error);
  }
};

app.listen(mainPort, "0.0.0.0", async () => {
  console.log(`🚀 Server started at PORT - ${mainPort}`);
  console.log(`📍 API Base URL: http://localhost:${mainPort}/v1`);

  // Initialize services after server starts
  await initializeServices();
});
