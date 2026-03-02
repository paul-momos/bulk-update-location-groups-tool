export interface Location {
  momosId: string;
  locationName: string;
  brandId: string;
  brandName: string;
  accountId: string;
  status?: string;
  outletStatus?: string;
  locationGroups?: string[];
}

export interface LocationGroup {
  id: string;
  locationGroup: string;
  brandId: string;
  accountId: string;
  status: string;
  outletLocationGroups: string[];
}

export interface CsvRow {
  "Location Name": string;
  "Location ID (optional)"?: string;
  "Target Location Groups": string;
}

export interface NormalizedCsvRow {
  locationName: string;
  locationId?: string;
  groups: string[];
}

export interface BrandOption {
  brandId: string;
  brandName: string;
}

export interface ReadyToUpdateRow {
  locationGroupId: string;
  locationGroupName: string;
  inputLocationIds: string[];
  effectiveLocationIds: string[];
}

export interface LocationChangeDetail {
  locationName: string;
  locationId: string;
  existingGroups: string[];
  groupsAdded: string[];
  groupsRemoved: string[];
  missingGroups: string[];
}

export interface ValidationIssueRow {
  rowNumber: number;
  locationName: string;
  locationId?: string;
  targetGroupsRaw: string;
  missingGroups: string[];
  reason: string;
}
