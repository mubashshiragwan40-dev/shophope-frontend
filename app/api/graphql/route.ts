// app/api/graphql/route.ts
import { NextRequest, NextResponse } from "next/server";

const UPSTREAM_GRAPHQL_URL: string =
  process.env.WOOCOMMERCE_GRAPHQL_URL ||
  (process.env.NEXT_PUBLIC_WORDPRESS_API_URL?.startsWith("http")
    ? process.env.NEXT_PUBLIC_WORDPRESS_API_URL
    : "https://backend.shophope.online/graphql");

const REQUEST_TIMEOUT_MS: number = 20_000;

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const rawBody: string = await req.text();
    if (!rawBody || !rawBody.trim()) {
      return NextResponse.json(
        { data: null, errors: [{ message: "Empty GraphQL request body." }] },
        { status: 400 }
      );
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };

    const incomingAuth: string | null = req.headers.get("authorization");
    if (incomingAuth) {
      headers["Authorization"] = incomingAuth;
    }

    let lastErrorMessage = "Failed to reach store GraphQL service.";

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const upstreamRes: Response = await fetch(UPSTREAM_GRAPHQL_URL, {
          method: "POST",
          headers,
          body: rawBody,
          cache: "no-store",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        const text: string = await upstreamRes.text();

        if (upstreamRes.ok || upstreamRes.status < 500 || attempt === 1) {
          return new NextResponse(text, {
            status: upstreamRes.status,
            headers: {
              "Content-Type":
                upstreamRes.headers.get("content-type") || "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }

        lastErrorMessage = `Upstream store responded with ${upstreamRes.status}`;
      } catch (err: unknown) {
        lastErrorMessage =
          err instanceof Error ? err.message : "Upstream GraphQL request timed out.";
      }
    }

    return NextResponse.json(
      { data: null, errors: [{ message: lastErrorMessage }] },
      { status: 502 }
    );
  } catch (err: unknown) {
    const message: string =
      err instanceof Error ? err.message : "Unexpected GraphQL proxy error.";
    return NextResponse.json(
      { data: null, errors: [{ message }] },
      { status: 500 }
    );
  }
}