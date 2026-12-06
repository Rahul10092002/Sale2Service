import { baseApi } from '../../services/baseApi.js';

const rentalApi = baseApi.injectEndpoints({
  endpoints: builder => ({
    getRental: builder.query({
      query: ({ resource, ...params }) => ({ url: `/rentals/${resource}`, params }),
      transformResponse: response => response.data,
      providesTags: ['Rental'], keepUnusedDataFor: 0,
    }),
    rentalMutation: builder.mutation({
      query: ({ resource, body, method = 'POST', key }) => ({
        url: `/rentals/${resource}`, method, body,
        headers: { 'Idempotency-Key': key },
      }),
      transformResponse: response => response.data,
      invalidatesTags: (result, error) => error ? [] : ['Rental', 'Inventory'],
    }),
  }),
});
export const { useGetRentalQuery, useRentalMutationMutation } = rentalApi;
