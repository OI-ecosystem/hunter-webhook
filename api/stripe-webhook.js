// api/stripe-webhook.js v2.0 — Stripe events. Logic in _lib/stripe-handler.js.
import { handleStripe } from './_lib/stripe-handler.js';
export const config = { api: { bodyParser: false } };   // signature needs the raw body
export default handleStripe;
