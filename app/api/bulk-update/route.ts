import { NextRequest, NextResponse } from "next/server";

const BULK_UPDATE_URL =
  "https://dev-api.momos.io/api/v1/momos/location-groups/csv/bulk/update";

function extractAccessToken(rawInput: string): string {
  const normalized = rawInput.replace(/^Bearer\s+/i, "").trim();
  if (!normalized) return "";

  if (normalized.startsWith("{")) {
    try {
      const parsed = JSON.parse(normalized) as {
        accessToken?: unknown;
        token?: unknown;
      };
      if (typeof parsed.accessToken === "string" && parsed.accessToken.trim()) {
        return parsed.accessToken.trim();
      }
      if (typeof parsed.token === "string" && parsed.token.trim()) {
        return parsed.token.trim();
      }
    } catch {
      return normalized;
    }
  }

  return normalized.replace(/^["']|["']$/g, "").trim();
}

function buildQuickLoginCookie(token: string): string {
  return `quickLogin=${JSON.stringify({
    quickLogin: true,
    accessToken: token,
  })};`;
}

export async function POST(request: NextRequest) {
  const tokenHeader = request.headers.get("x-access-token")?.trim();
  const token = tokenHeader ? extractAccessToken(tokenHeader) : "";

  if (!token) {
    return NextResponse.json(
      { error: "Missing x-access-token header" },
      { status: 400 }
    );
  }

  try {
    const incomingFormData = await request.formData();
    const outboundFormData = new FormData();

    for (const [key, value] of incomingFormData.entries()) {
      outboundFormData.append(key, value);
    }

    const response = await fetch(BULK_UPDATE_URL, {
      method: "POST",
      headers: {
        Cookie: buildQuickLoginCookie(token),
      },
      body: outboundFormData,
    });

    const text = await response.text();
    let data: unknown = text;

    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = text;
    }

    if (!response.ok) {
      return NextResponse.json(
        {
          error: "Failed to execute bulk update",
          details: data,
          upstreamStatus: response.status,
          upstreamStatusText: response.statusText,
        },
        { status: response.status }
      );
    }

    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      {
        error: "Unexpected error forwarding bulk update",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}
