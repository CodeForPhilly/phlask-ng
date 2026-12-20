// Generated from contracts/phlask.me/resources/v1.json, contracts/phlask.me/providers/v1.json by scripts/generate-types.ts.
// Do not edit: change the contract, then run `bun run types:generate`.

export interface HoursPoint {
  date: string;
  day: number;
  hour: number;
  minute: number;
  truncated: boolean;
}

export const resourceTypeValues = ["BATHROOM", "FOOD", "FORAGE", "WATER"] as const;
export type ResourceType = (typeof resourceTypeValues)[number];

export const statusValues = ["HIDDEN", "NONOPERATIONAL", "OPERATIONAL"] as const;
export type Status = (typeof statusValues)[number];

export const entryTypeValues = ["OPEN", "RESTRICTED", "UNSURE"] as const;
export type EntryType = (typeof entryTypeValues)[number];

export const sourceTypeValues = ["MANUAL", "MIGRATION", "WEB_SCRAPE"] as const;
export type SourceType = (typeof sourceTypeValues)[number];

export interface Source {
  type: SourceType;
  url?: string;
  logoUrl?: string;
  scheduleId?: string;
}

export interface Verification {
  verified: boolean;
  lastModified: string;
  verifier?: string;
}

export interface Hours {
  open: HoursPoint;
  close: HoursPoint;
}

export const waterDispenserTypeValues = [
  "BOTTLE_FILLER",
  "DRINKING_FOUNTAIN",
  "SINK",
  "SODA_MACHINE",
  "VESSEL",
  "WATER_COOLER",
] as const;
export type WaterDispenserType = (typeof waterDispenserTypeValues)[number];

export const waterTagValues = ["BYOB", "FILTERED", "ID_REQUIRED", "WHEELCHAIR_ACCESSIBLE"] as const;
export type WaterTag = (typeof waterTagValues)[number];

export interface Water {
  dispenserType?: WaterDispenserType[];
  tags?: WaterTag[];
}

export const foodTypeValues = ["NON_PERISHABLE", "PERISHABLE", "PREPARED"] as const;
export type FoodType = (typeof foodTypeValues)[number];

export const foodDistributionTypeValues = ["DELIVERY", "EAT_ON_SITE", "PICKUP"] as const;
export type FoodDistributionType = (typeof foodDistributionTypeValues)[number];

export const foodOrganizationTypeValues = [
  "BUSINESS",
  "GOVERNMENT",
  "NON_PROFIT",
  "UNSURE",
] as const;
export type FoodOrganizationType = (typeof foodOrganizationTypeValues)[number];

export interface Food {
  foodType?: FoodType[];
  distributionType?: FoodDistributionType[];
  organizationName?: string;
  organizationUrl?: string;
  organizationType?: FoodOrganizationType;
  tags?: string[];
}

export const forageTypeValues = ["FLOWERS", "FRUIT", "LEAVES", "NUT", "ROOT"] as const;
export type ForageType = (typeof forageTypeValues)[number];

export interface Forage {
  forageType?: ForageType[];
  tags?: string[];
}

export const bathroomTagValues = [
  "CHANGING_TABLE",
  "FAMILY",
  "GENDER_NEUTRAL",
  "HAS_FOUNTAIN",
  "SINGLE_OCCUPANCY",
  "WHEELCHAIR_ACCESSIBLE",
] as const;
export type BathroomTag = (typeof bathroomTagValues)[number];

export interface Bathroom {
  tags?: BathroomTag[];
}

/** A place on the PHLASK map: free water, food, a foraging site or a public bathroom. Absent fields mean no value: records never hold empty strings, empty arrays or empty tables. */
export interface Resource {
  /** The source database's id; the record's key. */
  id: number;
  resourceType: ResourceType;
  name?: string;
  description?: string;
  guidelines?: string;
  address?: string;
  city?: string;
  /** Free text in the source: both abbreviations and full names. */
  state: string;
  zipCode?: string;
  latitude: number;
  longitude: number;
  /** Google Places id. */
  gpId?: string;
  status: Status;
  /** Keys of the providers this resource's listing came from, sorted. */
  providers?: string[];
  entryType: EntryType;
  version: number;
  dateCreated: string;
  /** ISO 8601 with no offset, as the source stores it. */
  lastModified: string;
  source: Source;
  verification: Verification;
  hours?: Hours[];
  /** File names of photos held outside this repository. */
  images?: string[];
  water?: Water;
  food?: Food;
  forage?: Forage;
  bathroom?: Bathroom;
}

/** An organization whose listings appear on the PHLASK map. Absent fields mean no value. */
export interface Provider {
  /** The record's key, made from the name. */
  slug: string;
  /** The source database's id. */
  id: number;
  name: string;
  websiteUrl?: string;
  logoUrl?: string;
  createdAt: string;
}
