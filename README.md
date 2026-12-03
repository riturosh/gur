This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## BahariSMS (optional second SMS gateway)

The existing SMSBangladesh gateway remains available. Select **BahariSMS** under Admin → Settings → SMS & Outbox → SMS Gateway Provider to route the existing order lifecycle and manual/test messages through BahariSMS.

Set these values in Vercel Project → Settings → Environment Variables (server-side only):

- `BAHARI_SMS_API_KEY` — required secret; create it in BahariSMS Dashboard → Developer → API keys with `Send SMS (sms:send)` permission.
- `BAHARI_SMS_BRAND` — required business/brand name for any future verification-code (OTP) messages.
- `BAHARI_SMS_SENDER_ID` — optional approved sender ID; the Admin SMS Sender ID field takes precedence.
- `BAHARI_SMS_DLR_SECRET` — optional HMAC-SHA256 secret for delivery reports.

Base URL: `https://baharisms.com/api/v1`. The API key is never stored in Supabase or returned to the browser.

Configure the BahariSMS DLR push URL as `https://YOUR_DOMAIN/api/webhooks/baharisms/dlr` and use the same secret as `BAHARI_SMS_DLR_SECRET`. Apply the migration `supabase/migrations/20261204000001_baharisms_delivery_reports.sql` before enabling DLR.

Run the mocked API tests with `npm test -- baharisms.test.ts`. These tests never send real SMS. Test the live connection only from the Admin SMS settings after setting the environment variables and selecting BahariSMS.
