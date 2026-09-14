import { createHandler } from './app.mjs';
// Stateless request entry shared by explicit platform API functions.
// Existing Production credentials are injected by Vercel; no local secret file is loaded.
const handler = createHandler();
export default handler;
