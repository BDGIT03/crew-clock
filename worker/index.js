import { runScheduler } from './scheduler.js';
import { accountRoutes } from "./accounts.js";


export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduler(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    const allowedOrigins = [
      "http://localhost:5173",
      "https://bdgit03.github.io"
    ];

    const headers = {
      "Cache-Control": "no-store",
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type"
    };

    if (allowedOrigins.includes(origin)) {
      headers["Access-Control-Allow-Origin"] = origin;
    }

    const json = (data, status = 200) =>
      Response.json(data, { status, headers });

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers
      });
    }


    if (
      url.pathname === "/register" ||
      url.pathname === "/vapid-key" ||
      url.pathname.startsWith("/user/")
    ) {
      return accountRoutes(request, env, headers);
    }

    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }

    if (url.pathname === "/health") {
      return json({
        app: "Lazy Clock",
        status: "online",
        version: "0.5.0"
      });
    }

    if (url.pathname === "/calendar") {
      if (
        !env.ACCESS_TOKEN ||
        request.headers.get("Authorization") !==
        `Bearer ${env.ACCESS_TOKEN}`
      ) {
        return json({ error: "Unauthorized" }, 401);
      }

      let stage = "URL parsing";
      try {
        const feed = new URL(
          env.LASSO_FEED.trim()
            .replace(/^webcal:/i, "https:")
        );

        if (
          feed.origin !== "https://m4.lasso.io" ||
          !/^\/calendars\/feed\/[a-f0-9-]+\/lasso(?:_user)?\.ics$/i.test(feed.pathname) ||
          feed.username || feed.password ||
          feed.search || feed.hash
        ) {
          return json({ error: "Invalid calendar URL" }, 400);
        }

        stage = "Fetching LASSO";
        const response = await fetch(feed.toString(), {
          redirect: "manual"
        });

        if (!response.ok) {
          return json({ error: "Calendar unavailable", upstreamStatus: response.status }, 502);
        }

        stage = "Reading response";
        const calendar = await response.text();

        if (!calendar.includes("BEGIN:VCALENDAR")) {
          return json({ error: "Invalid calendar data" }, 502);
        }

        return new Response(calendar, {
          headers: {
            ...headers,
            "Content-Type": "text/calendar; charset=utf-8"
          }
        });

      } catch (error) {
        return json({
          error: "Calendar connection failed",
          type: error.name,
          stage
        }, 502);
      }
    }

    return json({ error: "Not found" }, 404);
  }
};
