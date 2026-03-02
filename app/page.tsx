"use client";

import { useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDot,
  Loader2,
  MessageSquare,
  Send,
  Shield,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";

import type {
  BrandOption,
  CsvRow,
  Location,
  LocationChangeDetail,
  LocationGroup,
  NormalizedCsvRow,
  ReadyToUpdateRow,
  ValidationIssueRow,
} from "@/src/types";

type ActionMode = "append" | "replace";

interface AiChatMessage {
  role: "system" | "assistant" | "user";
  content: string;
}

interface ValidationResult {
  readyToUpdate: ReadyToUpdateRow[];
  locationChanges: LocationChangeDetail[];
  unmatchedLocations: ValidationIssueRow[];
  missingGroups: ValidationIssueRow[];
  allMissingGroupNames: string[];
  skippedNoGroups: number;
}

const CSV_HEADERS = {
  locationName: "Location Name",
  locationId: "Location ID (optional)",
  targetGroups: "Target Location Groups",
} as const;

const STEP_LABELS = [
  "Connect Token",
  "Select Brand",
  "Validate CSV",
  "Execute Update",
] as const;

const EMPTY_VALIDATION: ValidationResult = {
  readyToUpdate: [],
  locationChanges: [],
  unmatchedLocations: [],
  missingGroups: [],
  allMissingGroupNames: [],
  skippedNoGroups: 0,
};

function toDisplayError(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== "object") return fallback;
  const asRecord = payload as Record<string, unknown>;
  const details =
    asRecord.details && typeof asRecord.details === "object"
      ? (asRecord.details as Record<string, unknown>)
      : null;

  const directMessage =
    typeof asRecord.message === "string"
      ? asRecord.message
      : typeof asRecord.error === "string"
      ? asRecord.error
      : "";

  const nestedMessage =
    details && typeof details.message === "string"
      ? details.message
      : details && typeof details.error === "string"
        ? details.error
        : "";

  const upstreamStatus =
    typeof asRecord.upstreamStatus === "number"
      ? `${asRecord.upstreamStatus}`
      : "";
  const statusSuffix = upstreamStatus ? ` (upstream ${upstreamStatus})` : "";

  return (nestedMessage || directMessage || fallback) + statusSuffix;
}

function dedupeGroups(groups: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of groups) {
    const key = raw.trim().toLowerCase();
    if (key && !seen.has(key)) {
      seen.add(key);
      result.push(raw.trim());
    }
  }
  return result;
}

function downloadCsvFile(csv: string, fileName: string) {
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

function smartDefaultMapping(headers: string[]) {
  const normalized = headers.map((header) => header.toLowerCase());
  const locationName =
    headers[normalized.findIndex((h) => h.includes("location") && h.includes("name"))] ??
    "";
  const locationId =
    headers[normalized.findIndex((h) => h.includes("location") && h.includes("id"))] ?? "";

  const targetGroupsIdx = normalized.findIndex(
    (h) => h.includes("target") && h.includes("group")
  );
  const fallbackGroupsIdx =
    targetGroupsIdx < 0
      ? normalized.findIndex((h) => h.includes("group") && !h.includes("existing"))
      : -1;
  const targetGroups = headers[targetGroupsIdx >= 0 ? targetGroupsIdx : fallbackGroupsIdx] ?? "";

  return { locationName, locationId, targetGroups };
}

export default function Home() {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [token, setToken] = useState("");
  const [isConnecting, setIsConnecting] = useState(false);
  const [isLoadingGroups, setIsLoadingGroups] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isAiFormatting, setIsAiFormatting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [allLocations, setAllLocations] = useState<Location[]>([]);
  const [filteredLocations, setFilteredLocations] = useState<Location[]>([]);
  const [filteredGroups, setFilteredGroups] = useState<LocationGroup[]>([]);
  const [brands, setBrands] = useState<BrandOption[]>([]);
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [activeAccountId, setActiveAccountId] = useState("");
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [rawCsvText, setRawCsvText] = useState("");
  const [csvDelimiter, setCsvDelimiter] = useState(",");
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [csvRows, setCsvRows] = useState<string[][]>([]);
  const [columnMapping, setColumnMapping] = useState({
    locationName: "",
    locationId: "",
    targetGroups: "",
  });
  const [actionMode, setActionMode] = useState<ActionMode>("append");
  const [aiModel, setAiModel] = useState("gpt-4.1-mini");
  const [aiRows, setAiRows] = useState<NormalizedCsvRow[] | null>(null);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [aiChatMessages, setAiChatMessages] = useState<AiChatMessage[]>([]);
  const [aiUserInput, setAiUserInput] = useState("");
  const [aiPhase, setAiPhase] = useState<"idle" | "analyzing" | "ready" | "cleaning">("idle");
  const aiChatEndRef = useRef<HTMLDivElement>(null);

  const [validationResult, setValidationResult] =
    useState<ValidationResult>(EMPTY_VALIDATION);

  const hasToken = token.trim().length > 0;
  const step1Complete = allLocations.length > 0;
  const step2Complete = selectedBrandId.length > 0;
  const hasUploadedCsv = Boolean(uploadedFileName);
  const step3Complete =
    validationResult.readyToUpdate.length > 0 &&
    validationResult.unmatchedLocations.length === 0 &&
    validationResult.missingGroups.length === 0;
  const step4Complete = Boolean(successMessage);

  const currentStep = useMemo(() => {
    if (!step1Complete) return 1;
    if (!step2Complete) return 2;
    if (!hasUploadedCsv) return 3;
    if (!step3Complete) return 3;
    return 4;
  }, [step1Complete, step2Complete, hasUploadedCsv, step3Complete]);

  const mappingReady = Boolean(columnMapping.locationName && columnMapping.targetGroups);
  const totalIssues =
    validationResult.unmatchedLocations.length + validationResult.missingGroups.length;

  async function handleConnect() {
    setErrorMessage(null);
    setSuccessMessage(null);
    setSelectedBrandId("");
    setActiveAccountId("");
    setFilteredGroups([]);
    setFilteredLocations([]);
    setValidationResult(EMPTY_VALIDATION);
    setUploadedFileName(null);
    setCsvHeaders([]);
    setCsvRows([]);
    setAiRows(null);

    if (!hasToken) {
      setErrorMessage("Please paste a valid impersonation access token.");
      return;
    }

    setIsConnecting(true);
    try {
      const response = await fetch("/api/locations", {
        method: "GET",
        headers: {
          "x-access-token": token.trim(),
        },
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(toDisplayError(payload, "Failed to fetch locations."));
      }

      const locations: Location[] = Array.isArray(payload) ? payload : [];
      setAllLocations(locations);

      const accountId = locations[0]?.accountId ?? "";
      setActiveAccountId(accountId);

      const brandMap = new Map<string, string>();
      for (const location of locations) {
        if (location.brandId && location.brandName) {
          brandMap.set(location.brandId, location.brandName);
        }
      }

      const uniqueBrands: BrandOption[] = Array.from(brandMap.entries())
        .map(([brandId, brandName]) => ({ brandId, brandName }))
        .sort((a, b) => a.brandName.localeCompare(b.brandName));

      setBrands(uniqueBrands);
    } catch (error) {
      setAllLocations([]);
      setBrands([]);
      setErrorMessage(error instanceof Error ? error.message : "Unable to connect.");
    } finally {
      setIsConnecting(false);
    }
  }

  async function handleBrandSelect(brandId: string) {
    setSelectedBrandId(brandId);
    setValidationResult(EMPTY_VALIDATION);
    setSuccessMessage(null);
    setErrorMessage(null);
    setAiRows(null);

    if (!brandId) {
      setFilteredLocations([]);
      setFilteredGroups([]);
      return;
    }

    const matchingLocations = allLocations.filter(
      (location) => location.brandId === brandId
    );
    setFilteredLocations(matchingLocations);

    setIsLoadingGroups(true);
    try {
      const response = await fetch("/api/groups", {
        method: "GET",
        headers: {
          "x-access-token": token.trim(),
        },
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(toDisplayError(payload, "Failed to fetch location groups."));
      }

      const allGroups: LocationGroup[] = Array.isArray(payload) ? payload : [];
      const matchingGroups = allGroups.filter((group) => group.brandId === brandId);
      setFilteredGroups(matchingGroups);
    } catch (error) {
      setFilteredGroups([]);
      setErrorMessage(error instanceof Error ? error.message : "Failed to load groups.");
    } finally {
      setIsLoadingGroups(false);
    }
  }

  async function ingestCsvFile(file: File) {
    try {
      setErrorMessage(null);
      setSuccessMessage(null);
      setValidationResult(EMPTY_VALIDATION);
      setAiRows(null);
      setUploadedFileName(file.name);
      const text = await file.text();
      setRawCsvText(text);

      const firstLine = text.split("\n")[0] ?? "";
      const semicolonCount = (firstLine.match(/;/g) ?? []).length;
      const commaCount = (firstLine.match(/,/g) ?? []).length;
      const detectedDelimiter = semicolonCount > commaCount ? ";" : ",";
      setCsvDelimiter(detectedDelimiter);

      const parsed = Papa.parse<string[]>(text, {
        delimiter: detectedDelimiter,
        skipEmptyLines: true,
      });

      if (parsed.errors.length > 0) {
        throw new Error(parsed.errors[0]?.message ?? "CSV parse failed.");
      }

      const rows = parsed.data ?? [];
      if (!rows.length) {
        throw new Error("CSV is empty.");
      }

      const rawHeaders = rows[0] ?? [];
      const headers = rawHeaders.map((header, idx) => {
        const cleaned = `${header ?? ""}`.trim();
        return cleaned || `Column ${idx + 1}`;
      });

      setCsvHeaders(headers);
      setCsvRows(rows.slice(1));
      setColumnMapping(smartDefaultMapping(headers));
    } catch (error) {
      setCsvHeaders([]);
      setCsvRows([]);
      setUploadedFileName(null);
      setErrorMessage(error instanceof Error ? error.message : "Failed to parse CSV.");
    }
  }

  function buildMappedRows(): NormalizedCsvRow[] {
    if (!mappingReady) {
      throw new Error("Map Location Name and Target Location Groups before validating.");
    }

    const indexOf = (header: string) => csvHeaders.findIndex((h) => h === header);
    const locationNameIndex = indexOf(columnMapping.locationName);
    const locationIdIndex = columnMapping.locationId ? indexOf(columnMapping.locationId) : -1;
    const targetGroupsIndex = indexOf(columnMapping.targetGroups);

    if (locationNameIndex < 0 || targetGroupsIndex < 0) {
      throw new Error("Column mapping is incomplete.");
    }

    return csvRows.map((row) => {
      const locationName = `${row[locationNameIndex] ?? ""}`.trim();
      const locationId = locationIdIndex >= 0 ? `${row[locationIdIndex] ?? ""}`.trim() : "";
      const targetGroupsRaw = `${row[targetGroupsIndex] ?? ""}`.trim();

      return {
        locationName,
        locationId,
        groups: dedupeGroups(
          targetGroupsRaw.includes("|")
            ? targetGroupsRaw.split("|").map((value) => value.trim()).filter(Boolean)
            : targetGroupsRaw.includes(";")
              ? targetGroupsRaw.split(";").map((value) => value.trim()).filter(Boolean)
              : targetGroupsRaw.split(",").map((value) => value.trim()).filter(Boolean)
        ),
      };
    });
  }

  function validateRows(rows: NormalizedCsvRow[]): ValidationResult {
    const locationByMomosId = new Map<string, Location>();
    const locationByName = new Map<string, Location>();
    for (const location of filteredLocations) {
      locationByMomosId.set(location.momosId.trim(), location);
      locationByName.set(location.locationName.trim().toLowerCase(), location);
    }

    const groupByName = new Map<string, LocationGroup>();
    const groupById = new Map<string, LocationGroup>();
    for (const group of filteredGroups) {
      groupByName.set(group.locationGroup.trim().toLowerCase(), group);
      groupById.set(group.id, group);
    }

    const groupToLocationIds = new Map<string, Set<string>>();
    const unmatchedLocations: ValidationIssueRow[] = [];
    const missingGroups: ValidationIssueRow[] = [];
    const allMissingGroupNamesSet = new Set<string>();
    let skippedNoGroups = 0;

    const locationChanges: LocationChangeDetail[] = [];
    const locationTargetGroupIds = new Map<string, Set<string>>();
    const locationMissingNames = new Map<string, Set<string>>();
    const processedLocations = new Map<string, Location>();

    rows.forEach((row, index) => {
      const rowNumber = index + 2;
      const locationName = row.locationName.trim();
      const locationId = (row.locationId ?? "").trim();
      const targetGroupsRaw = row.groups.join(", ");

      const matchedLocation =
        (locationId ? locationByMomosId.get(locationId) : undefined) ??
        (locationName ? locationByName.get(locationName.toLowerCase()) : undefined);

      if (!matchedLocation) {
        unmatchedLocations.push({
          rowNumber,
          locationName,
          locationId,
          targetGroupsRaw,
          missingGroups: [],
          reason: "Location not found for the selected brand.",
        });
        return;
      }

      if (matchedLocation.brandId !== selectedBrandId) {
        unmatchedLocations.push({
          rowNumber,
          locationName,
          locationId,
          targetGroupsRaw,
          missingGroups: [],
          reason: "Security check failed: location brand does not match selected brand.",
        });
        return;
      }

      if (activeAccountId && matchedLocation.accountId !== activeAccountId) {
        unmatchedLocations.push({
          rowNumber,
          locationName,
          locationId,
          targetGroupsRaw,
          missingGroups: [],
          reason: `Security check failed: location account (${matchedLocation.accountId}) does not match active account (${activeAccountId}).`,
        });
        return;
      }

      if (row.groups.length === 0) {
        skippedNoGroups++;
        return;
      }

      processedLocations.set(matchedLocation.momosId, matchedLocation);

      const missingForRow: string[] = [];
      const matchedGroupsForRow: LocationGroup[] = [];

      for (const groupName of row.groups) {
        const group = groupByName.get(groupName.toLowerCase());
        if (!group) {
          missingForRow.push(groupName);
          allMissingGroupNamesSet.add(groupName);
          continue;
        }
        if (group.brandId !== selectedBrandId) {
          missingForRow.push(`${groupName} (brand mismatch)`);
          allMissingGroupNamesSet.add(groupName);
          continue;
        }
        if (activeAccountId && group.accountId !== activeAccountId) {
          missingForRow.push(`${groupName} (account mismatch)`);
          allMissingGroupNamesSet.add(groupName);
          continue;
        }
        matchedGroupsForRow.push(group);
      }

      if (!locationTargetGroupIds.has(matchedLocation.momosId)) {
        locationTargetGroupIds.set(matchedLocation.momosId, new Set());
        locationMissingNames.set(matchedLocation.momosId, new Set());
      }
      for (const g of matchedGroupsForRow) {
        locationTargetGroupIds.get(matchedLocation.momosId)!.add(g.id);
      }
      for (const name of missingForRow) {
        locationMissingNames.get(matchedLocation.momosId)!.add(name);
      }

      if (missingForRow.length > 0) {
        missingGroups.push({
          rowNumber,
          locationName,
          locationId,
          targetGroupsRaw,
          missingGroups: missingForRow,
          reason: "One or more target groups are invalid for the selected brand.",
        });
        return;
      }

      for (const group of matchedGroupsForRow) {
        if (!groupToLocationIds.has(group.id)) {
          groupToLocationIds.set(group.id, new Set<string>());
        }
        groupToLocationIds.get(group.id)?.add(matchedLocation.momosId);
      }
    });

    for (const [locId, loc] of processedLocations.entries()) {
      const existingGroupIds = new Set(loc.locationGroups ?? []);
      const csvTargetIds = locationTargetGroupIds.get(locId) ?? new Set();
      const missingNames = Array.from(locationMissingNames.get(locId) ?? []);

      const existingGroupNames = Array.from(existingGroupIds)
        .map((gid) => groupById.get(gid)?.locationGroup ?? gid)
        .sort();

      let addedNames: string[];
      let removedNames: string[];

      if (actionMode === "append") {
        addedNames = Array.from(csvTargetIds)
          .filter((gid) => !existingGroupIds.has(gid))
          .map((gid) => groupById.get(gid)?.locationGroup ?? gid)
          .sort();
        removedNames = [];
      } else {
        addedNames = Array.from(csvTargetIds)
          .filter((gid) => !existingGroupIds.has(gid))
          .map((gid) => groupById.get(gid)?.locationGroup ?? gid)
          .sort();
        removedNames = Array.from(existingGroupIds)
          .filter((gid) => !csvTargetIds.has(gid))
          .map((gid) => groupById.get(gid)?.locationGroup ?? gid)
          .sort();
      }

      locationChanges.push({
        locationName: loc.locationName,
        locationId: loc.momosId,
        existingGroups: existingGroupNames,
        groupsAdded: addedNames,
        groupsRemoved: removedNames,
        missingGroups: missingNames,
      });
    }

    locationChanges.sort((a, b) => a.locationName.localeCompare(b.locationName));

    const readyToUpdate: ReadyToUpdateRow[] = [];

    for (const [groupId, csvLocationIdsSet] of groupToLocationIds.entries()) {
      const group = filteredGroups.find((item) => item.id === groupId);
      if (!group) continue;

      const inputLocationIds = Array.from(csvLocationIdsSet);
      const effectiveLocationIds =
        actionMode === "append"
          ? Array.from(new Set([...(group.outletLocationGroups ?? []), ...inputLocationIds]))
          : inputLocationIds;

      readyToUpdate.push({
        locationGroupId: group.id,
        locationGroupName: group.locationGroup,
        inputLocationIds,
        effectiveLocationIds,
      });
    }

    return {
      readyToUpdate,
      locationChanges,
      unmatchedLocations,
      missingGroups,
      allMissingGroupNames: Array.from(allMissingGroupNamesSet).sort(),
      skippedNoGroups,
    };
  }

  function handleValidate() {
    try {
      setErrorMessage(null);
      setSuccessMessage(null);
      const rows = aiRows && aiRows.length > 0 ? aiRows : buildMappedRows();
      const validation = validateRows(rows);
      setValidationResult(validation);
    } catch (error) {
      setValidationResult(EMPTY_VALIDATION);
      setErrorMessage(error instanceof Error ? error.message : "Validation failed.");
    }
  }

  function scrollAiChat() {
    setTimeout(() => aiChatEndRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
  }

  async function handleAiAnalyze() {
    if (!rawCsvText.trim()) {
      setErrorMessage("Upload a CSV first.");
      return;
    }

    setAiChatOpen(true);
    setAiPhase("analyzing");
    setAiRows(null);
    setErrorMessage(null);
    setSuccessMessage(null);
    setValidationResult(EMPTY_VALIDATION);

    const systemMsg: AiChatMessage = {
      role: "system",
      content: "Analyzing your CSV structure...",
    };
    setAiChatMessages([systemMsg]);
    scrollAiChat();

    try {
      const response = await fetch("/api/ai-format", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv: rawCsvText, model: aiModel, action: "analyze" }),
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(toDisplayError(payload, "AI analysis failed."));
      }

      const truncNote = payload?.wasTruncated
        ? `\n\n_Note: Sampled first ${payload.sampledRows} of ${payload.totalRows} rows._`
        : "";

      const assistantMsg: AiChatMessage = {
        role: "assistant",
        content: (payload?.analysis ?? "No analysis returned.") + truncNote,
      };
      setAiChatMessages([systemMsg, assistantMsg]);
      setAiPhase("ready");
      scrollAiChat();
    } catch (error) {
      const errMsg: AiChatMessage = {
        role: "system",
        content: `Error: ${error instanceof Error ? error.message : "Analysis failed."}`,
      };
      setAiChatMessages([systemMsg, errMsg]);
      setAiPhase("idle");
    }
  }

  async function handleAiSendMessage() {
    const userText = aiUserInput.trim();
    if (!userText) return;

    const userMsg: AiChatMessage = { role: "user", content: userText };
    const updatedMessages = [...aiChatMessages, userMsg];
    setAiChatMessages(updatedMessages);
    setAiUserInput("");
    setAiPhase("analyzing");
    scrollAiChat();

    try {
      const response = await fetch("/api/ai-format", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          csv: rawCsvText,
          model: aiModel,
          action: "analyze",
          conversationHistory: updatedMessages
            .filter((m) => m.role !== "system")
            .map((m) => ({ role: m.role, content: m.content })),
        }),
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(toDisplayError(payload, "AI response failed."));
      }

      const assistantMsg: AiChatMessage = {
        role: "assistant",
        content: payload?.analysis ?? "No response.",
      };
      setAiChatMessages([...updatedMessages, assistantMsg]);
      setAiPhase("ready");
      scrollAiChat();
    } catch (error) {
      const errMsg: AiChatMessage = {
        role: "system",
        content: `Error: ${error instanceof Error ? error.message : "Failed."}`,
      };
      setAiChatMessages([...updatedMessages, errMsg]);
      setAiPhase("ready");
    }
  }

  async function handleAiClean() {
    setAiPhase("cleaning");
    const cleaningMsg: AiChatMessage = {
      role: "system",
      content: "Cleaning and normalizing your CSV data...",
    };
    const updatedMessages = [...aiChatMessages, cleaningMsg];
    setAiChatMessages(updatedMessages);
    scrollAiChat();

    try {
      const conversationHistory = aiChatMessages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role, content: m.content }));

      const response = await fetch("/api/ai-format", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          csv: rawCsvText,
          model: aiModel,
          action: "clean",
          conversationHistory,
          userContext: aiUserInput.trim() || undefined,
        }),
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(toDisplayError(payload, "AI cleaning failed."));
      }

      const rows = Array.isArray(payload?.rows) ? payload.rows : [];
      const normalizedRows: NormalizedCsvRow[] = rows.map((item: unknown) => {
        const row = item as { locationName?: unknown; locationId?: unknown; groups?: unknown };
        const groupsRaw = row.groups;
        const rawEntries = Array.isArray(groupsRaw)
          ? groupsRaw.map((value) => `${value}`.trim()).filter(Boolean)
          : (() => {
              const str = `${groupsRaw ?? ""}`;
              const sep = str.includes("|") ? "|" : str.includes(";") ? ";" : ",";
              return str.split(sep).map((value) => value.trim()).filter(Boolean);
            })();
        return {
          locationName: `${row.locationName ?? ""}`.trim(),
          locationId: `${row.locationId ?? ""}`.trim(),
          groups: dedupeGroups(rawEntries),
        };
      });

      const locationByName = new Map<string, Location>();
      for (const loc of filteredLocations) {
        locationByName.set(loc.locationName.trim().toLowerCase(), loc);
      }
      let enrichedCount = 0;
      const enrichedRows = normalizedRows.map((row) => {
        if (row.locationId) return row;
        const match = locationByName.get(row.locationName.trim().toLowerCase());
        if (match) {
          enrichedCount++;
          return { ...row, locationId: match.momosId };
        }
        return row;
      });

      setAiRows(enrichedRows);
      const truncNote = payload?.wasTruncated
        ? ` (sampled first ${payload.sampledRows} of ${payload.totalRows} rows)`
        : "";
      const enrichNote = enrichedCount > 0
        ? ` Auto-mapped **${enrichedCount}** Momos Location ID(s) by name.`
        : "";

      const doneMsg: AiChatMessage = {
        role: "assistant",
        content: `Done! Cleaned **${enrichedRows.length} row(s)**${truncNote}.${enrichNote} Click **Validate CSV** to continue.`,
      };
      setAiChatMessages([...updatedMessages, doneMsg]);
      setAiPhase("idle");
      setSuccessMessage(
        `AI cleaned ${enrichedRows.length} row(s)${truncNote}.${enrichedCount > 0 ? ` Auto-mapped ${enrichedCount} Location ID(s).` : ""} Click Validate CSV.`
      );
      scrollAiChat();
    } catch (error) {
      const errMsg: AiChatMessage = {
        role: "system",
        content: `Error: ${error instanceof Error ? error.message : "Cleaning failed."}`,
      };
      setAiChatMessages([...updatedMessages, errMsg]);
      setAiPhase("ready");
    }
  }

  function downloadMissingGroupsCsv() {
    const names = validationResult.allMissingGroupNames;
    const csvRows = names.map((name) => ({ "Group Name (not found)": name }));
    const csv = Papa.unparse(csvRows);
    downloadCsvFile(csv, "missing-groups.csv");
  }

  function downloadLocationChangesCsv() {
    const csvRows = validationResult.locationChanges.map((loc) => ({
      "Location Name": loc.locationName,
      "Location ID": loc.locationId,
      "Existing Groups": loc.existingGroups.join(", "),
      "Groups Added": loc.groupsAdded.join(", "),
      "Groups Removed": loc.groupsRemoved.join(", "),
      "Unrecognized Groups": loc.missingGroups.join(", "),
    }));
    const csv = Papa.unparse(csvRows);
    downloadCsvFile(csv, "location-changes.csv");
  }

  function downloadTemplateCsv() {
    const templateRows: CsvRow[] = [
      {
        "Location Name": "Downtown Flagship",
        "Location ID (optional)": "5b004396-6522-4c21-897e-a84d243c7512",
        "Target Location Groups": "Northeast | Manhattan",
      },
    ];
    const csv = Papa.unparse(templateRows, { delimiter: ";" });
    downloadCsvFile(csv, "location-group-bulk-update-template.csv");
  }

  function downloadSelectedBrandLocationsCsv() {
    const groupNameById = new Map(filteredGroups.map((group) => [group.id, group.locationGroup]));
    const rows = filteredLocations.map((location) => ({
      "Location Name": location.locationName ?? "",
      "Location ID (optional)": location.momosId ?? "",
      "Target Location Groups": "",
      "Existing Location Groups": (location.locationGroups ?? [])
        .map((groupId) => groupNameById.get(groupId) ?? groupId)
        .join(" | "),
    }));

    const csv = Papa.unparse(rows, { delimiter: ";" });
    downloadCsvFile(csv, "selected-brand-locations.csv");
  }

  async function executeBulkUpdate() {
    if (!step3Complete) {
      setErrorMessage("Resolve validation issues before executing bulk update.");
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    setIsUploading(true);

    try {
      const groupedRows = validationResult.readyToUpdate.map((group) => ({
        "Location Group ID": group.locationGroupId,
        "Location Group Name": group.locationGroupName,
        "Location IDs": group.effectiveLocationIds.join(","),
      }));

      const csv = Papa.unparse(groupedRows);
      const csvBlob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const file = new File([csvBlob], "bulk-location-group-update.csv", {
        type: "text/csv",
      });

      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/bulk-update", {
        method: "POST",
        headers: {
          "x-access-token": token.trim(),
        },
        body: formData,
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(toDisplayError(payload, "Bulk update failed."));
      }

      setSuccessMessage(
        `Bulk update executed successfully in ${actionMode.toUpperCase()} mode.`
      );
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Bulk update execution failed.");
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 px-6 py-4 shadow-sm backdrop-blur">
        <div className="mx-auto max-w-6xl">
          <div className="flex items-center justify-between">
            <h1 className="text-lg font-semibold">Location Group Bulk Update Tool</h1>
            <div className="hidden gap-3 md:flex">
              {STEP_LABELS.map((label, index) => {
                const stepNumber = index + 1;
                const isDone = stepNumber < currentStep || (stepNumber === 4 && step4Complete);
                const isActive = stepNumber === currentStep;
                return (
                  <div
                    key={label}
                    className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5"
                  >
                    <div
                      className={`flex h-5 w-5 items-center justify-center rounded-full text-xs ${
                        isDone
                          ? "bg-emerald-600 text-white"
                          : isActive
                            ? "bg-blue-600 text-white"
                            : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      {isDone ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <span>{stepNumber}</span>
                      )}
                    </div>
                    <span className={`text-xs ${isActive ? "font-semibold" : "text-slate-600"}`}>
                      {label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-6xl space-y-6 px-6 py-6">

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-4 text-lg font-semibold">Step 1: Connect</h2>
          <div className="flex flex-col gap-3 md:flex-row">
            <div className="relative flex-1">
              <Shield className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Paste Impersonation Access Token"
                className="w-full rounded-md border border-slate-300 py-2 pr-3 pl-10 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-100 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={handleConnect}
              disabled={!hasToken || isConnecting}
              className="inline-flex items-center justify-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300"
            >
              {isConnecting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Connecting...
                </>
              ) : (
                "Connect"
              )}
            </button>
          </div>

          <details className="mt-3 text-sm text-slate-500">
            <summary className="cursor-pointer font-medium text-slate-600 hover:text-slate-800">
              How to get your Impersonation Access Token
            </summary>
            <ol className="mt-2 ml-4 list-decimal space-y-1.5 text-slate-500">
              <li>Go to <span className="font-medium text-slate-700">MASA</span> and search for the merchant account.</li>
              <li>Open Chrome DevTools (<kbd className="rounded border border-slate-300 bg-slate-100 px-1 text-xs">F12</kbd>) → <span className="font-medium text-slate-700">Network</span> tab.</li>
              <li>Click <span className="font-medium text-slate-700">Login</span> to impersonate the user.</li>
              <li>Back in MASA, open the <span className="font-medium text-slate-700">Network</span> tab and search for <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">quick-login</code>.</li>
              <li>Click the request → go to the <span className="font-medium text-slate-700">Preview</span> tab.</li>
              <li>Right-click the response object → <span className="font-medium text-slate-700">Copy object</span>.</li>
              <li>Paste it directly into the input above.</li>
            </ol>
            <p className="mt-2 text-xs text-slate-400">
              Accepts a raw JWT, a <code className="font-mono">Bearer &lt;token&gt;</code> string, or the full copied object.
            </p>
          </details>

          {step1Complete && (
            <div className="mt-3 space-y-1">
              <p className="text-sm text-emerald-700">
                Connected. {allLocations.length} locations loaded.
              </p>
              {activeAccountId && (
                <p className="text-sm text-slate-600">
                  Account ID: <span className="font-mono font-medium text-slate-800">{activeAccountId}</span>
                </p>
              )}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-4 text-lg font-semibold">Step 2: Select Target Brand</h2>
          <select
            value={selectedBrandId}
            disabled={!step1Complete || isLoadingGroups}
            onChange={(event) => void handleBrandSelect(event.target.value)}
            className="w-full rounded-md border border-slate-300 p-2 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-100 focus:outline-none disabled:bg-slate-100"
          >
            <option value="">Select a brand</option>
            {brands.map((brand) => (
              <option key={brand.brandId} value={brand.brandId}>
                {brand.brandName}
              </option>
            ))}
          </select>
          {step2Complete && (
            <p className="mt-3 text-sm text-slate-700">
              {filteredLocations.length} matching locations and {filteredGroups.length} matching
              groups loaded.
            </p>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-4 text-lg font-semibold">Step 3: Upload, Map Columns, Validate</h2>

          <div className="mb-4 rounded-md border border-blue-200 bg-blue-50 p-3">
            <p className="text-sm text-blue-900">
              Download a starter file, then upload your CSV and map columns before validating.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={downloadTemplateCsv}
                className="rounded-md border border-blue-300 bg-white px-3 py-2 text-sm text-blue-700 hover:bg-blue-100"
              >
                Download CSV Template
              </button>
              <button
                type="button"
                onClick={downloadSelectedBrandLocationsCsv}
                disabled={!step2Complete}
                className="rounded-md border border-blue-300 bg-white px-3 py-2 text-sm text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Download Selected Brand Locations CSV
              </button>
            </div>
          </div>

          <div className="mb-4 rounded-md border border-slate-200 p-4">
            <p className="mb-2 text-sm font-medium">Action Mode</p>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="actionMode"
                  checked={actionMode === "append"}
                  onChange={() => setActionMode("append")}
                />
                <span>
                  Append <span className="text-slate-500">(default, keeps existing members)</span>
                </span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="actionMode"
                  checked={actionMode === "replace"}
                  onChange={() => setActionMode("replace")}
                />
                <span>Replace <span className="text-slate-500">(CSV is source of truth)</span></span>
              </label>
            </div>
          </div>

          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragActive(false);
              if (!step2Complete) return;
              const droppedFile = event.dataTransfer.files?.[0];
              if (droppedFile) {
                void ingestCsvFile(droppedFile);
              }
            }}
            className={`rounded-xl border-2 border-dashed p-8 text-center transition ${
              dragActive ? "border-blue-500 bg-blue-50" : "border-slate-300 bg-slate-50"
            } ${!step2Complete ? "pointer-events-none opacity-60" : ""}`}
          >
            <UploadCloud className="mx-auto h-8 w-8 text-slate-500" />
            <p className="mt-3 text-sm text-slate-700">Drop your CSV here, or click to browse.</p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={!step2Complete}
              className="mt-4 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-100 disabled:cursor-not-allowed"
            >
              Choose File
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(event) => {
                const pickedFile = event.target.files?.[0];
                if (pickedFile) {
                  void ingestCsvFile(pickedFile);
                }
                event.target.value = "";
              }}
            />
            {uploadedFileName && (
              <p className="mt-3 text-xs text-slate-600">Loaded file: {uploadedFileName}</p>
            )}
          </div>

          <div className="mt-4 rounded-md border border-slate-200 p-4">
            <h3 className="mb-3 text-sm font-semibold">
              {hasUploadedCsv ? "CSV Preview" : "Template Preview"}
            </h3>
            {(() => {
              const previewHeaders = hasUploadedCsv && csvHeaders.length > 0
                ? csvHeaders
                : [CSV_HEADERS.locationName, CSV_HEADERS.locationId, CSV_HEADERS.targetGroups];
              const previewRows = hasUploadedCsv && csvRows.length > 0
                ? csvRows.slice(0, 5)
                : [["Downtown Flagship", "5b004396-6522-4c21-897e-a84d243c7512", "Northeast | Manhattan"]];
              const mappedCols = new Set([
                columnMapping.locationName,
                columnMapping.locationId,
                columnMapping.targetGroups,
              ].filter(Boolean));
              const mappingLabels: Record<string, string> = {};
              if (columnMapping.locationName) mappingLabels[columnMapping.locationName] = CSV_HEADERS.locationName;
              if (columnMapping.locationId) mappingLabels[columnMapping.locationId] = CSV_HEADERS.locationId;
              if (columnMapping.targetGroups) mappingLabels[columnMapping.targetGroups] = CSV_HEADERS.targetGroups;

              return (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b">
                        {previewHeaders.map((header) => (
                          <th
                            key={header}
                            className={`py-2 pr-3 text-left font-medium ${
                              mappedCols.has(header)
                                ? "bg-blue-50 text-blue-700"
                                : "text-slate-500"
                            }`}
                          >
                            <span>{header}</span>
                            {mappingLabels[header] && (
                              <span className="ml-1.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                                ← {mappingLabels[header]}
                              </span>
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.map((row, rowIndex) => (
                        <tr key={rowIndex} className="border-b last:border-b-0">
                          {previewHeaders.map((header, colIndex) => (
                            <td
                              key={header}
                              className={`max-w-48 truncate py-1.5 pr-3 ${
                                mappedCols.has(header) ? "bg-blue-50/50" : ""
                              }`}
                            >
                              {row[colIndex] ?? ""}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {hasUploadedCsv && csvRows.length > 5 && (
                    <p className="mt-1 text-[10px] text-slate-400">
                      Showing 5 of {csvRows.length} rows
                    </p>
                  )}
                  {!hasUploadedCsv && (
                    <p className="mt-1 text-[10px] text-slate-400">
                      This is a template preview. Upload a CSV to see your data.
                    </p>
                  )}
                </div>
              );
            })()}
          </div>

          {hasUploadedCsv && csvHeaders.length > 0 && (
            <div className="mt-4 rounded-md border border-slate-200 p-4">
              <h3 className="mb-3 text-sm font-semibold">Column Mapping</h3>
              <p className="mb-3 text-xs text-slate-500">
                Map each <span className="font-semibold text-blue-700">Momos field</span> to the matching <span className="font-semibold text-slate-700">CSV column</span> from your file.
              </p>
              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-blue-600">Momos Field</span>
                  <span className="mb-2 block text-sm font-medium text-slate-800">{CSV_HEADERS.locationName}</span>
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Your CSV Column</span>
                  <select
                    value={columnMapping.locationName}
                    onChange={(event) =>
                      setColumnMapping((prev) => ({
                        ...prev,
                        locationName: event.target.value,
                      }))
                    }
                    className="w-full rounded-md border border-slate-300 bg-white p-2 text-sm"
                  >
                    <option value="">Select column…</option>
                    {csvHeaders.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-blue-600">Momos Field</span>
                  <span className="mb-2 block text-sm font-medium text-slate-800">{CSV_HEADERS.locationId}</span>
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Your CSV Column</span>
                  <select
                    value={columnMapping.locationId}
                    onChange={(event) =>
                      setColumnMapping((prev) => ({
                        ...prev,
                        locationId: event.target.value,
                      }))
                    }
                    className="w-full rounded-md border border-slate-300 bg-white p-2 text-sm"
                  >
                    <option value="">Not provided</option>
                    {csvHeaders.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-blue-600">Momos Field</span>
                  <span className="mb-2 block text-sm font-medium text-slate-800">{CSV_HEADERS.targetGroups}</span>
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Your CSV Column</span>
                  <select
                    value={columnMapping.targetGroups}
                    onChange={(event) =>
                      setColumnMapping((prev) => ({
                        ...prev,
                        targetGroups: event.target.value,
                      }))
                    }
                    className="w-full rounded-md border border-slate-300 bg-white p-2 text-sm"
                  >
                    <option value="">Select column…</option>
                    {csvHeaders.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <select
                  value={aiModel}
                  onChange={(event) => setAiModel(event.target.value)}
                  className="rounded-md border border-violet-300 bg-violet-50 px-2 py-2 text-sm text-violet-700"
                >
                  <optgroup label="GPT-4.1">
                    <option value="gpt-4.1">GPT-4.1</option>
                    <option value="gpt-4.1-mini">GPT-4.1 Mini</option>
                    <option value="gpt-4.1-nano">GPT-4.1 Nano</option>
                  </optgroup>
                  <optgroup label="GPT-4o">
                    <option value="gpt-4o">GPT-4o</option>
                    <option value="gpt-4o-mini">GPT-4o Mini</option>
                  </optgroup>
                  <optgroup label="o-series (Reasoning)">
                    <option value="o4-mini">o4-mini</option>
                    <option value="o3">o3</option>
                    <option value="o3-mini">o3-mini</option>
                    <option value="o1">o1</option>
                    <option value="o1-mini">o1-mini</option>
                    <option value="o1-pro">o1-pro</option>
                  </optgroup>
                  <optgroup label="GPT-4.5">
                    <option value="gpt-4.5-preview">GPT-4.5 Preview</option>
                  </optgroup>
                  <optgroup label="Legacy">
                    <option value="gpt-4-turbo">GPT-4 Turbo</option>
                    <option value="gpt-4">GPT-4</option>
                    <option value="gpt-3.5-turbo">GPT-3.5 Turbo</option>
                  </optgroup>
                </select>
                <button
                  type="button"
                  onClick={() => void handleAiAnalyze()}
                  disabled={aiPhase === "analyzing" || aiPhase === "cleaning" || !rawCsvText.trim()}
                  className="inline-flex items-center rounded-md border border-violet-300 bg-violet-50 px-3 py-2 text-sm text-violet-700 hover:bg-violet-100 disabled:opacity-60"
                >
                  {aiPhase === "analyzing" ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Analyzing...
                    </>
                  ) : (
                    <>
                      <Sparkles className="mr-2 h-4 w-4" />
                      Clean Messy CSV with AI
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleValidate}
                  disabled={!mappingReady && !(aiRows && aiRows.length > 0)}
                  className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-emerald-300"
                >
                  Validate CSV
                </button>
              </div>

              {aiChatOpen && (
                <div className="mt-4 rounded-md border border-violet-200 bg-violet-50/50">
                  <div className="flex items-center justify-between border-b border-violet-200 px-4 py-2">
                    <span className="flex items-center gap-2 text-sm font-semibold text-violet-800">
                      <MessageSquare className="h-4 w-4" />
                      AI CSV Assistant
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAiChatOpen(false);
                        setAiChatMessages([]);
                        setAiPhase("idle");
                      }}
                      className="text-violet-500 hover:text-violet-700"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="max-h-80 space-y-3 overflow-y-auto px-4 py-3">
                    {aiChatMessages.map((msg, idx) => (
                      <div
                        key={idx}
                        className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${
                            msg.role === "user"
                              ? "bg-violet-600 text-white"
                              : msg.role === "assistant"
                                ? "border border-violet-200 bg-white text-slate-800"
                                : "bg-violet-100 text-violet-700 italic"
                          }`}
                        >
                          {msg.content}
                        </div>
                      </div>
                    ))}
                    {(aiPhase === "analyzing" || aiPhase === "cleaning") && (
                      <div className="flex justify-start">
                        <div className="flex items-center gap-2 rounded-lg bg-violet-100 px-3 py-2 text-sm text-violet-700">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          {aiPhase === "analyzing" ? "Thinking..." : "Cleaning data..."}
                        </div>
                      </div>
                    )}
                    <div ref={aiChatEndRef} />
                  </div>

                  <div className="border-t border-violet-200 px-4 py-3">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={aiUserInput}
                        onChange={(event) => setAiUserInput(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            void handleAiSendMessage();
                          }
                        }}
                        placeholder="Answer questions or give instructions..."
                        disabled={aiPhase === "analyzing" || aiPhase === "cleaning"}
                        className="flex-1 rounded-md border border-violet-300 px-3 py-2 text-sm focus:border-violet-500 focus:ring-2 focus:ring-violet-100 focus:outline-none disabled:bg-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => void handleAiSendMessage()}
                        disabled={!aiUserInput.trim() || aiPhase === "analyzing" || aiPhase === "cleaning"}
                        className="rounded-md bg-violet-600 px-3 py-2 text-white hover:bg-violet-700 disabled:opacity-50"
                      >
                        <Send className="h-4 w-4" />
                      </button>
                    </div>
                    {aiPhase === "ready" && (
                      <button
                        type="button"
                        onClick={() => void handleAiClean()}
                        className="mt-2 w-full rounded-md bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700"
                      >
                        <Sparkles className="mr-2 inline h-4 w-4" />
                        Clean CSV Now
                      </button>
                    )}
                    {aiRows && aiRows.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const rows = aiRows.map((row) => ({
                            [CSV_HEADERS.locationName]: row.locationName,
                            [CSV_HEADERS.locationId]: row.locationId ?? "",
                            [CSV_HEADERS.targetGroups]: dedupeGroups(row.groups).join(" | "),
                          }));
                          downloadCsvFile(
                            Papa.unparse(rows, { delimiter: ";" }),
                            "ai-cleaned-csv.csv"
                          );
                        }}
                        className="mt-2 w-full rounded-md border border-violet-300 bg-white px-4 py-2 text-sm font-medium text-violet-700 hover:bg-violet-50"
                      >
                        Download Cleaned CSV
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {hasUploadedCsv && (validationResult.locationChanges.length > 0 || validationResult.unmatchedLocations.length > 0 || validationResult.missingGroups.length > 0 || validationResult.skippedNoGroups > 0) && (
            <div className="mt-4 space-y-4">

              <div className="rounded-md border border-slate-200 bg-slate-50 p-4">
                <h3 className="mb-2 text-sm font-semibold">Validation Summary</h3>
                <div className="flex flex-wrap gap-4 text-sm">
                  <span className="text-emerald-700">
                    {validationResult.locationChanges.length} location(s) with changes
                  </span>
                  <span className="text-slate-500">
                    {validationResult.readyToUpdate.length} group(s) to update
                  </span>
                  {validationResult.unmatchedLocations.length > 0 && (
                    <span className="text-amber-700">
                      {validationResult.unmatchedLocations.length} unmatched location(s)
                    </span>
                  )}
                  {validationResult.allMissingGroupNames.length > 0 && (
                    <span className="text-red-700">
                      {validationResult.allMissingGroupNames.length} unrecognized group(s)
                    </span>
                  )}
                  {validationResult.skippedNoGroups > 0 && (
                    <span className="text-slate-400">
                      {validationResult.skippedNoGroups} skipped (no groups)
                    </span>
                  )}
                </div>
              </div>

              {validationResult.locationChanges.length > 0 && (
                <div className="rounded-md border border-slate-200 p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold">
                      Location Changes ({actionMode === "append" ? "Append" : "Replace"} mode)
                    </h3>
                    <button
                      type="button"
                      onClick={downloadLocationChangesCsv}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Export CSV
                    </button>
                  </div>
                  <div className="max-h-96 overflow-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-white">
                        <tr className="border-b text-left text-slate-600">
                          <th className="py-2 pr-3">Location</th>
                          <th className="py-2 pr-3">Existing Groups</th>
                          <th className="py-2 pr-3">
                            <span className="text-emerald-700">+ Added</span>
                          </th>
                          {actionMode === "replace" && (
                            <th className="py-2 pr-3">
                              <span className="text-red-700">− Removed</span>
                            </th>
                          )}
                          <th className="py-2">
                            <span className="text-amber-700">⚠ Unrecognized</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {validationResult.locationChanges.map((loc) => (
                          <tr key={loc.locationId} className="border-b last:border-b-0 align-top">
                            <td className="py-2 pr-3 font-medium">{loc.locationName}</td>
                            <td className="py-2 pr-3 text-slate-500">
                              {loc.existingGroups.length > 0 ? loc.existingGroups.join(", ") : "—"}
                            </td>
                            <td className="py-2 pr-3">
                              {loc.groupsAdded.length > 0 ? (
                                <span className="text-emerald-700">{loc.groupsAdded.join(", ")}</span>
                              ) : (
                                <span className="text-slate-300">—</span>
                              )}
                            </td>
                            {actionMode === "replace" && (
                              <td className="py-2 pr-3">
                                {loc.groupsRemoved.length > 0 ? (
                                  <span className="text-red-700">{loc.groupsRemoved.join(", ")}</span>
                                ) : (
                                  <span className="text-slate-300">—</span>
                                )}
                              </td>
                            )}
                            <td className="py-2">
                              {loc.missingGroups.length > 0 ? (
                                <span className="text-amber-700">{loc.missingGroups.join(", ")}</span>
                              ) : (
                                <span className="text-slate-300">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {validationResult.unmatchedLocations.length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-4">
                  <h3 className="text-sm font-semibold text-amber-800">
                    {validationResult.unmatchedLocations.length} Unmatched Location(s)
                  </h3>
                  <p className="mt-1 text-xs text-amber-700">
                    These CSV rows could not be matched and will not be included in the update.
                  </p>
                  <ul className="mt-2 max-h-40 overflow-auto text-xs text-amber-800">
                    {validationResult.unmatchedLocations.map((issue) => (
                      <li key={issue.rowNumber} className="py-0.5">
                        Row {issue.rowNumber}: <span className="font-medium">{issue.locationName || "(blank)"}</span> — {issue.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {validationResult.allMissingGroupNames.length > 0 && (
                <div className="rounded-md border border-red-200 bg-red-50 p-4">
                  <p className="flex items-center gap-2 text-sm font-medium text-red-700">
                    <AlertTriangle className="h-4 w-4" />
                    {validationResult.allMissingGroupNames.length} group(s) referenced in the CSV don&apos;t exist yet.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {validationResult.allMissingGroupNames.map((name) => (
                      <span key={name} className="rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800">
                        {name}
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={downloadMissingGroupsCsv}
                    className="mt-3 rounded-md bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700"
                  >
                    Export Missing Groups CSV
                  </button>
                </div>
              )}

              {hasUploadedCsv && totalIssues > 0 && (
                <p className="text-sm text-red-700">
                  Fix all issues to enable execution.
                </p>
              )}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="mb-4 text-lg font-semibold">Step 4: Execute Bulk Update</h2>

          {step3Complete && (
            <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3">
              <p className="text-sm font-medium text-amber-800">Confirm before executing:</p>
              <ul className="mt-1 space-y-0.5 text-sm text-amber-700">
                <li>
                  Brand: <span className="font-semibold">{brands.find((b) => b.brandId === selectedBrandId)?.brandName ?? selectedBrandId}</span>
                </li>
                {activeAccountId && (
                  <li>
                    Account ID: <span className="font-mono font-semibold">{activeAccountId}</span>
                  </li>
                )}
                <li>
                  Mode: <span className="font-semibold">{actionMode === "append" ? "Append" : "Replace"}</span>
                </li>
                <li>
                  Locations affected: <span className="font-semibold">{validationResult.locationChanges.length}</span>
                </li>
                <li>
                  Groups to update: <span className="font-semibold">{validationResult.readyToUpdate.length}</span>
                </li>
              </ul>
            </div>
          )}

          <button
            type="button"
            onClick={() => void executeBulkUpdate()}
            disabled={!step3Complete || isUploading}
            className="inline-flex items-center rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-emerald-300"
          >
            {isUploading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Executing...
              </>
            ) : (
              "Execute Bulk Update"
            )}
          </button>
          {!step3Complete && hasUploadedCsv && (
            <p className="mt-2 text-sm text-slate-600">
              Validation must pass cleanly before execution.
            </p>
          )}
        </section>

        {errorMessage && (
          <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {errorMessage}
          </div>
        )}
        {successMessage && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">
            {successMessage}
          </div>
        )}
      </main>
    </div>
  );
}
