// Same-origin by default: Vite proxies /api in development and nginx proxies it in Docker.
// Set VITE_API_URL only when the API lives on another host.
export const API_URL: string = import.meta.env.VITE_API_URL ?? '';
