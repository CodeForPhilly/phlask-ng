// Readable labels for the codes in the records. Each table covers every value
// its contract lists, so a new value in a contract is a type error here. Tags
// the contracts leave open (food and forage) fall back to `humanize`.

import {
  type BathroomTag,
  type EntryType,
  type FoodDistributionType,
  type FoodOrganizationType,
  type FoodType,
  type ForageType,
  type Hours,
  type Resource,
  type ResourceType,
  type SourceType,
  type Status,
  type WaterDispenserType,
  type WaterTag,
} from "./contracts.gen.ts";

export const resourceTypeLabels: Record<ResourceType, string> = {
  WATER: "Water",
  FOOD: "Food",
  FORAGE: "Foraging",
  BATHROOM: "Bathrooms",
};

/** What one place of each type is called, for names made up when a place has none. */
export const placeNouns: Record<ResourceType, string> = {
  WATER: "Water source",
  FOOD: "Food site",
  FORAGE: "Foraging site",
  BATHROOM: "Bathroom",
};

export const statusLabels: Record<Status, string> = {
  OPERATIONAL: "Open",
  NONOPERATIONAL: "Closed or not working",
  HIDDEN: "Hidden",
};

export const entryTypeLabels: Record<EntryType, string> = {
  OPEN: "Open to everyone",
  RESTRICTED: "Some limits on who can use it",
  UNSURE: "Not known who can use it",
};

export const sourceTypeLabels: Record<SourceType, string> = {
  MANUAL: "Added by hand",
  MIGRATION: "Moved from an older database",
  WEB_SCRAPE: "Collected from a website",
};

export const waterDispenserLabels: Record<WaterDispenserType, string> = {
  BOTTLE_FILLER: "Bottle filler",
  DRINKING_FOUNTAIN: "Drinking fountain",
  SINK: "Sink",
  SODA_MACHINE: "Soda machine",
  VESSEL: "Water jug",
  WATER_COOLER: "Water cooler",
};

export const waterTagLabels: Record<WaterTag, string> = {
  BYOB: "Bring your own bottle",
  FILTERED: "Filtered",
  ID_REQUIRED: "ID required",
  WHEELCHAIR_ACCESSIBLE: "Wheelchair accessible",
};

export const foodTypeLabels: Record<FoodType, string> = {
  NON_PERISHABLE: "Shelf-stable food",
  PERISHABLE: "Fresh food",
  PREPARED: "Prepared meals",
};

export const foodDistributionLabels: Record<FoodDistributionType, string> = {
  DELIVERY: "Delivery",
  EAT_ON_SITE: "Eat on site",
  PICKUP: "Pick up",
};

export const foodOrganizationLabels: Record<FoodOrganizationType, string> = {
  BUSINESS: "Business",
  GOVERNMENT: "Government",
  NON_PROFIT: "Nonprofit",
  UNSURE: "Not known",
};

export const forageTypeLabels: Record<ForageType, string> = {
  FLOWERS: "Flowers",
  FRUIT: "Fruit",
  LEAVES: "Leaves",
  NUT: "Nuts",
  ROOT: "Roots",
};

export const bathroomTagLabels: Record<BathroomTag, string> = {
  CHANGING_TABLE: "Changing table",
  FAMILY: "Family restroom",
  GENDER_NEUTRAL: "Gender neutral",
  HAS_FOUNTAIN: "Has a water fountain",
  SINGLE_OCCUPANCY: "One person at a time",
  WHEELCHAIR_ACCESSIBLE: "Wheelchair accessible",
};

/** Words that stay in capitals when a code is turned into a label. */
const ACRONYMS = new Set(["ID", "SNAP", "WIC", "EBT", "LGBTQ", "ADA"]);

/** `NO_ID_REQUIRED` → `No ID required`. For codes no table lists. */
export function humanize(code: string): string {
  const words = code
    .split(/[_\s]+/u)
    .filter((word) => word !== "")
    .map((word) => (ACRONYMS.has(word.toUpperCase()) ? word.toUpperCase() : word.toLowerCase()));
  if (words.length === 0) {
    return code;
  }
  const [first, ...rest] = words;
  const head = ACRONYMS.has(first) ? first : first.charAt(0).toUpperCase() + first.slice(1);
  return [head, ...rest].join(" ");
}

/** The label a table gives a code, or the code made readable. */
export function labelFor(table: Readonly<Record<string, string>>, code: string): string {
  return Object.hasOwn(table, code) ? table[code] : humanize(code);
}

/** The place's name, or one made from its type and address. */
export function displayName(resource: Pick<Resource, "name" | "resourceType" | "address">): string {
  if (resource.name !== undefined) {
    return resource.name;
  }
  const noun = placeNouns[resource.resourceType];
  return resource.address === undefined ? `${noun} with no name` : `${noun} at ${resource.address}`;
}

/** One line for the address, without repeating a city the street address already names. */
export function formatAddress(
  resource: Pick<Resource, "address" | "city" | "state" | "zipCode">,
): string | null {
  const { address, city, state, zipCode } = resource;
  const locality = [city, [state, zipCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  if (address === undefined) {
    return city === undefined ? null : locality;
  }
  if (city !== undefined && address.toLowerCase().includes(city.toLowerCase())) {
    return address;
  }
  return city === undefined ? address : `${address}, ${locality}`;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function formatTime(hour: number, minute: number): string {
  const suffix = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${suffix}`;
}

/** Opening hours as one line a day, Sunday first: `Monday: 9:00 AM to 5:30 PM`. */
export function formatHours(hours: Hours[]): string[] {
  const sorted = hours.toSorted(
    (a, b) =>
      a.open.day - b.open.day ||
      a.open.hour * 60 + a.open.minute - (b.open.hour * 60 + b.open.minute),
  );
  const byDay = new Map<number, string[]>();
  for (const { open, close } of sorted) {
    const span = `${formatTime(open.hour, open.minute)} to ${formatTime(close.hour, close.minute)}`;
    byDay.set(open.day, [...(byDay.get(open.day) ?? []), span]);
  }
  return [...byDay].map(([day, spans]) => `${DAY_NAMES[day] ?? `Day ${day}`}: ${spans.join(", ")}`);
}

/**
 * What each field of a resource is called, by its path in the record with dots
 * (`water.dispenserType`). The suggestion form and the review screen use them.
 */
export const fieldLabels: Readonly<Record<string, string>> = {
  id: "Record id",
  resourceType: "Type of place",
  name: "Name",
  description: "About this place",
  guidelines: "Guidelines",
  address: "Street address",
  city: "City",
  state: "State",
  zipCode: "ZIP code",
  latitude: "Latitude",
  longitude: "Longitude",
  gpId: "Google Places id",
  status: "Is it working?",
  providers: "Listed by",
  entryType: "Who can use it",
  version: "Version",
  dateCreated: "Added",
  lastModified: "Last changed",
  "source.type": "Where the listing came from",
  "source.url": "Source web page",
  "source.logoUrl": "Source logo",
  "source.scheduleId": "Source schedule id",
  "verification.verified": "Checked",
  "verification.lastModified": "Checked on",
  "verification.verifier": "Checked by",
  hours: "Hours",
  images: "Photos",
  "water.dispenserType": "Kind of tap",
  "water.tags": "Features",
  "food.foodType": "Kind of food",
  "food.distributionType": "How to get it",
  "food.organizationName": "Organization's name",
  "food.organizationUrl": "Organization's website",
  "food.organizationType": "Kind of organization",
  "food.tags": "Notes",
  "forage.forageType": "What grows here",
  "forage.tags": "Notes",
  "bathroom.tags": "Features",
};

/** The label table for each enumerated field, by the same dotted path. */
export const optionLabels: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  resourceType: placeNouns,
  status: statusLabels,
  entryType: entryTypeLabels,
  "source.type": sourceTypeLabels,
  "water.dispenserType": waterDispenserLabels,
  "water.tags": waterTagLabels,
  "food.foodType": foodTypeLabels,
  "food.distributionType": foodDistributionLabels,
  "food.organizationType": foodOrganizationLabels,
  "forage.forageType": forageTypeLabels,
  "bathroom.tags": bathroomTagLabels,
};

/** A field's label: from `fieldLabels`, or its last name made readable. */
export function fieldLabel(key: string): string {
  if (Object.hasOwn(fieldLabels, key)) {
    return fieldLabels[key];
  }
  const last = key.split(".").at(-1) ?? key;
  return humanize(last.replaceAll(/([a-z])([A-Z])/gu, "$1_$2"));
}
