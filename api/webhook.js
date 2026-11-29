// api/webhook.js v2.0 — the same handler as /api/stripe-webhook.
//
// Until 28 Nov this was a separate handler that imported a package never
// installed here and issued codes the validator rejected. Whichever URL
// Stripe is configured to call, a purchase now takes the same path.
import { handleStripe } from './_lib/stripe-handler.js';
export const config = { api: { bodyParser: false } };
export default handleStripe;
