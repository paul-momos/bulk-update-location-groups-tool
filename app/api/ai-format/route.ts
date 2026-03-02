import { NextRequest, NextResponse } from "next/server";

export const runtime = "edge";

interface AiFormatRequestBody {
  csv: string;
  model?: string;
  action: "analyze" | "clean";
  userContext?: string;
  conversationHistory?: Array<{ role: string; content: string }>;
}


const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

const MAX_SAMPLE_ROWS = 150;

function truncateCsv(rawCsv: string): { text: string; totalRows: number; wasTruncated: boolean } {
  const lines = rawCsv.split("\n");
  const totalRows = Math.max(0, lines.length - 1);

  if (lines.length <= MAX_SAMPLE_ROWS + 1) {
    return { text: rawCsv, totalRows, wasTruncated: false };
  }

  const headerLine = lines[0];
  const sampleLines = lines.slice(1, MAX_SAMPLE_ROWS + 1);
  return {
    text: [headerLine, ...sampleLines].join("\n"),
    totalRows,
    wasTruncated: true,
  };
}

function buildAnalyzeMessages(csvSample: string, totalRows: number) {
  const systemPrompt = `You are an expert data analyst helping an Operations team clean a CSV file for a Location Group bulk update tool.

Your job in this step is to ANALYZE the CSV and help the user understand what you found. Be concise and structured.

IMPORTANT: Multiple columns can each contribute Location Group values. For example, if the CSV has columns City, State, Region, and DMA, EACH of those could be a source of group names. The final output will combine values from all selected group columns into a single array per row (e.g. groups: ["Jacksonville", "FL", "East"]).

Respond in this exact format (plain text, not JSON):

**CSV Analysis**
- Rows: [count]
- Columns detected: [list column names]

**My Recommendations**
- Location Name column: [which column and why]
- Location ID column: [which column, or "none found" if no UUID column]
- Location Group columns: [list ALL columns whose values could serve as group names — e.g. City, State, Region, DMA, Zone, District, Area, Market, etc. Explain that multiple can be selected and their values will be combined]

**Questions for you**
1. Which of these columns should I use for location groups? (You can pick multiple — I'll combine the values from each into a single groups list per location)
2. [Any other clarifying questions]
3. [If everything is clear, say "No questions — ready to clean when you are!"]

Keep it brief and actionable.`;

  return [
    { role: "system" as const, content: systemPrompt },
    {
      role: "user" as const,
      content: `Here is my CSV (${totalRows} total rows, showing a sample):\n\n${csvSample}`,
    },
  ];
}

function buildCleanMessages(
  csvSample: string,
  totalRows: number,
  conversationHistory: Array<{ role: string; content: string }>,
  userContext: string
) {
  const systemPrompt = `You are an expert data analyst. The user has a CSV they want to normalize into a strict JSON format for a Location Group bulk update tool.

Based on the conversation so far and the user's instructions, convert the CSV into a JSON object with a single key "rows" containing an array of objects. Each object must have:
- locationName (string): the store/location name
- locationId (string): ONLY if the CSV contains a column with real UUIDs (format: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx). Store numbers, external IDs, or sequential numbers like "1", "2", "00010-A" are NOT location IDs — set locationId to empty string for those. When in doubt, leave it empty.
- groups (array of strings): the location group names, cleaned and trimmed

IMPORTANT: The user may have selected MULTIPLE columns as sources for location groups (e.g. City, State, Region, DMA). For each row, take the value from EACH selected group column and include them all as separate entries in the "groups" array.

CRITICAL FORMATTING RULES for the "groups" array:
1. Each entry in the "groups" array is one complete group name — preserve it exactly as it appears in the source column. If a DMA column says "Jacksonville, FL", that entire string "Jacksonville, FL" is ONE group entry. Do NOT split it into "Jacksonville" and "FL".
2. Values from DIFFERENT columns become separate entries. Example: if City="Jacksonville" and State="FL" and DMA="Jacksonville, FL", the groups array should be ["Jacksonville", "FL", "Jacksonville, FL"] (before dedup).
3. DEDUPLICATE: Remove exact duplicates (case-insensitive). The groups array must contain unique values only.

Skip empty/blank values. Trim whitespace.

Return ONLY valid JSON. No markdown fences, no explanation outside the JSON.`;

  const messages: Array<{ role: string; content: string }> = [
    { role: "system", content: systemPrompt },
  ];

  for (const msg of conversationHistory) {
    messages.push({ role: msg.role, content: msg.content });
  }

  if (userContext.trim()) {
    messages.push({
      role: "user",
      content: `User instructions: ${userContext}\n\nNow clean the full CSV (${totalRows} rows):\n\n${csvSample}`,
    });
  } else {
    messages.push({
      role: "user",
      content: `Now clean the full CSV (${totalRows} rows):\n\n${csvSample}`,
    });
  }

  return messages;
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "Missing OPENAI_API_KEY environment variable." },
      { status: 500 }
    );
  }

  try {
    const body = (await request.json()) as AiFormatRequestBody;
    const rawCsv = `${body?.csv ?? ""}`.trim();
    const action = body?.action ?? "analyze";

    if (!rawCsv) {
      return NextResponse.json({ error: "Missing csv content." }, { status: 400 });
    }

    const model = `${body?.model ?? "gpt-4.1-mini"}`.trim() || "gpt-4.1-mini";
    const { text: csvSample, totalRows, wasTruncated } = truncateCsv(rawCsv);

    if (action === "analyze") {
      const messages = buildAnalyzeMessages(csvSample, totalRows);

      const response = await fetch(OPENAI_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model, temperature: 0, messages }),
      });

      const payload = await response.json();
      if (!response.ok) {
        const err = payload?.error?.message ?? JSON.stringify(payload?.error);
        return NextResponse.json(
          { error: `AI request failed (${response.status}). ${err}` },
          { status: response.status }
        );
      }

      const analysis = payload?.choices?.[0]?.message?.content ?? "";
      return NextResponse.json({
        action: "analyze",
        analysis,
        totalRows,
        wasTruncated,
        sampledRows: wasTruncated ? MAX_SAMPLE_ROWS : totalRows,
      });
    }

    const conversationHistory = Array.isArray(body?.conversationHistory)
      ? body.conversationHistory
      : [];
    const userContext = `${body?.userContext ?? ""}`;
    const messages = buildCleanMessages(csvSample, totalRows, conversationHistory, userContext);

    const response = await fetch(OPENAI_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages,
      }),
    });

    const payload = await response.json();
    if (!response.ok) {
      const err = payload?.error?.message ?? JSON.stringify(payload?.error);
      return NextResponse.json(
        { error: `AI request failed (${response.status}). ${err}` },
        { status: response.status }
      );
    }

    const outputText = payload?.choices?.[0]?.message?.content ?? "";
    if (!outputText.trim()) {
      return NextResponse.json(
        { error: "AI returned empty output." },
        { status: 502 }
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(outputText);
    } catch {
      return NextResponse.json(
        { error: "AI returned non-JSON output.", details: outputText },
        { status: 502 }
      );
    }

    const rows = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed !== null
        ? (Object.values(parsed).find(Array.isArray) ?? [])
        : [];

    return NextResponse.json({
      action: "clean",
      rows,
      totalRows,
      wasTruncated,
      sampledRows: wasTruncated ? MAX_SAMPLE_ROWS : totalRows,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: "Unexpected error in ai-format route.",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}
