import { Env } from "./env";
import { Telegram } from "./telegram";
import { handleWebhook } from "./webhook";
import { handleDebug, handleDebugPosts } from "./debug";
import { handleComment, handlePost, internalError } from "./api";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const tg = new Telegram(env.BOT_TOKEN);

    if (pathname === "/telegram" && request.method === "POST") return handleWebhook(request, env, tg);
    if (pathname === "/api/post" && request.method === "GET") return handlePost(request, env, tg).catch((err) => internalError(env, request, err));
    if (pathname === "/api/comment" && request.method === "POST") return handleComment(request, env, tg).catch((err) => internalError(env, request, err));
    if (pathname === "/debug/health" && request.method === "GET") return handleDebug(request, env, tg);
    if (pathname === "/debug/posts" && request.method === "GET") return handleDebugPosts(request, env);
    if (pathname.startsWith("/api/") || pathname.startsWith("/debug/") || pathname === "/telegram") return new Response("not found", { status: 404 });

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
