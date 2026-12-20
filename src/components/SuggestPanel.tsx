// The suggestion form: a new place, or an edit to one. A panel over the map,
// where a place's details otherwise show, so the map stays in view for the
// pin. See specs/screens/suggest.md.

import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { type LngLat } from "@/components/ResourceMap.tsx";
import { type ResourceType } from "@/lib/contracts.gen.ts";
import { displayName } from "@/lib/labels.ts";
import { type Place } from "@/lib/places.ts";
import {
  type Field,
  type FormValues,
  type Problems,
  checkRecord,
  describeProblems,
  editedRecord,
  emptyValues,
  formFields,
  mergePatch,
  newId,
  newRecord,
  subjectFor,
  valuesFromResource,
} from "@/lib/suggestion.ts";
import { cn } from "@/lib/utils.ts";
import { idempotencyKey, issuesOf, sendSuggestion, writeFailure } from "@/lib/writes.ts";

interface Props {
  /** The place to edit, or `null` for a new place. */
  original: Place | null;
  /** Ids the loaded places have, so a new place draws one of its own. */
  takenIds: ReadonlySet<number>;
  /** Hands the map the function that takes a spot picked on it, and takes it back on close. */
  onPickerChange: (picker: ((lngLat: LngLat) => void) | null) => void;
  /** The pin the form holds now, for the map's marker. */
  onPinChange: (pin: LngLat | null) => void;
  /** The middle of the part of the map that shows. */
  mapCenter: () => LngLat | null;
  onClose: () => void;
}

type Status =
  | { state: "editing" }
  | { state: "sending" }
  | { state: "sent"; id: string }
  | { state: "unchanged" };

/** Six decimals: about 10 cm, more than a phone's location is worth. */
function coordinate(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

function pinOf(values: FormValues): LngLat | null {
  const lat = Number(values.latitude);
  const lng = Number(values.longitude);
  if (values.latitude === undefined || values.longitude === undefined) {
    return null;
  }
  if (String(values.latitude).trim() === "" || String(values.longitude).trim() === "") {
    return null;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  return [lng, lat];
}

const PIN = ["latitude", "longitude"];

/** The problems less those of fields just edited: a fixed field stops being listed. */
function withoutFields(problems: Problems | null, keys: readonly string[]): Problems | null {
  if (!problems || !keys.some((key) => problems.fields[key] !== undefined)) {
    return problems;
  }
  const fields = { ...problems.fields };
  for (const key of keys) {
    delete fields[key];
  }
  return { ...problems, fields };
}

const inputClass =
  "mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-3 text-base aria-[invalid=true]:border-red-700";

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (message === undefined) {
    return null;
  }
  return (
    <p id={id} className="mt-1 text-sm font-medium text-red-800">
      {message}
    </p>
  );
}

function LabelText({ field }: { field: Field }) {
  return (
    <>
      {field.label}
      {field.required && <span className="font-normal text-muted-foreground"> (required)</span>}
    </>
  );
}

export function SuggestPanel({
  original,
  takenIds,
  onPickerChange,
  onPinChange,
  mapCenter,
  onClose,
}: Props) {
  const formId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState<FormValues>(() =>
    original ? valuesFromResource(original.resource) : emptyValues(),
  );
  const [problems, setProblems] = useState<Problems | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ state: "editing" });
  const [trap, setTrap] = useState("");
  const [locating, setLocating] = useState<string | null>(null);
  // One form, one key, one id, one start time; "Suggest another place" starts afresh.
  const [form, setForm] = useState(() => ({
    key: idempotencyKey(),
    id: newId(takenIds),
    openedAt: Date.now(),
  }));

  const type = (original?.resource.resourceType ?? values.resourceType ?? "") as ResourceType | "";
  const fields = useMemo(() => formFields(type), [type]);
  const byKey = useMemo(() => new Map(fields.map((field) => [field.key, field])), [fields]);
  const inputId = (key: string) => `${formId}-${key.replaceAll(".", "-")}`;

  useEffect(() => {
    heading.current?.focus();
  }, []);

  // A spot picked on the map (a click, a tap, or the marker dragged) becomes the pin.
  useEffect(() => {
    onPickerChange((lngLat) => {
      setValues((current) => ({
        ...current,
        longitude: coordinate(lngLat[0]),
        latitude: coordinate(lngLat[1]),
      }));
      setProblems((current) => withoutFields(current, PIN));
    });
    return () => onPickerChange(null);
  }, [onPickerChange]);

  const pin = pinOf(values);
  const pinLng = pin?.[0];
  const pinLat = pin?.[1];
  useEffect(() => {
    onPinChange(pinLng === undefined || pinLat === undefined ? null : [pinLng, pinLat]);
  }, [pinLng, pinLat, onPinChange]);
  useEffect(() => () => onPinChange(null), [onPinChange]);

  const set = (key: string, value: string | string[]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setProblems((current) => withoutFields(current, [key]));
  };

  const toggle = (key: string, option: string, on: boolean) => {
    setProblems((current) => withoutFields(current, [key]));
    setValues((current) => {
      const list = Array.isArray(current[key]) ? (current[key] as string[]) : [];
      return {
        ...current,
        [key]: on ? [...list, option] : list.filter((value) => value !== option),
      };
    });
  };

  const setPin = ([lng, lat]: LngLat) => {
    setValues((current) => ({ ...current, longitude: coordinate(lng), latitude: coordinate(lat) }));
    setProblems((current) => withoutFields(current, PIN));
  };

  const useMyLocation = () => {
    setLocating("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setPin([position.coords.longitude, position.coords.latitude]);
        setLocating(null);
      },
      () => setLocating("Your location is not available. Tap the map, or type the numbers."),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  const showProblems = (next: Problems, message: string | null) => {
    setProblems(next);
    setFailure(message);
    // After React draws the summary.
    window.setTimeout(() => summary.current?.focus(), 0);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (status.state === "sending") {
      return;
    }
    const now = new Date();
    const record = original
      ? editedRecord(original.resource, values, now)
      : newRecord(values, { id: form.id, now });
    const issues = checkRecord(record);
    if (issues.length > 0) {
      showProblems(describeProblems(issues, fields), null);
      return;
    }
    const change = original
      ? {
          op: "patch" as const,
          sheet: "resources",
          path: original.path,
          patch: mergePatch(original.resource as unknown as Record<string, unknown>, record),
        }
      : { op: "upsert" as const, sheet: "resources", record };
    if (change.op === "patch" && Object.keys(change.patch).length === 0) {
      showProblems({ fields: {}, general: [] }, "You have not changed anything yet.");
      return;
    }
    setProblems(null);
    setFailure(null);
    setStatus({ state: "sending" });
    try {
      const result = await sendSuggestion({
        body: { message: subjectFor(record, original ?? undefined), changes: [change] },
        idempotencyKey: form.key,
        openedAt: form.openedAt,
        trap,
      });
      setStatus(
        result.submission ? { state: "sent", id: result.submission.id } : { state: "unchanged" },
      );
      window.setTimeout(() => heading.current?.focus(), 0);
    } catch (error) {
      setStatus({ state: "editing" });
      showProblems(describeProblems(issuesOf(error), fields), writeFailure(error));
    }
  }

  const another = () => {
    setValues(emptyValues());
    setProblems(null);
    setFailure(null);
    setTrap("");
    setStatus({ state: "editing" });
    setForm({ key: idempotencyKey(), id: newId(takenIds), openedAt: Date.now() });
    window.setTimeout(() => heading.current?.focus(), 0);
  };

  const title = original
    ? `Suggest an edit to ${displayName(original.resource)}`
    : "Suggest a place";
  const fieldErrors = problems?.fields ?? {};
  // In the form's order, so the list reads as the form does.
  const summaryItems = [
    ...fields
      .filter((field) => fieldErrors[field.key] !== undefined)
      .map((field) => ({ key: field.key, text: `${field.label}: ${fieldErrors[field.key]}` })),
    ...(problems?.general ?? []).map((text, index) => ({ key: `general-${index}`, text })),
  ];

  // Latitude and longitude share one message, under the pair.
  const pinError = fieldErrors.latitude ?? fieldErrors.longitude;
  const errorId = (key: string) =>
    key === "longitude" ? `${inputId("latitude")}-error` : `${inputId(key)}-error`;
  const errorProps = (key: string) =>
    fieldErrors[key] === undefined
      ? {}
      : { "aria-invalid": true as const, "aria-describedby": errorId(key) };
  /** A group of checkboxes or radios: described by its message; each box is not itself invalid. */
  const groupProps = (key: string) =>
    fieldErrors[key] === undefined ? {} : { "aria-describedby": errorId(key) };

  function textField(
    key: string,
    extra: { inputMode?: "decimal"; multiline?: boolean; hint?: ReactNode } = {},
  ) {
    const field = byKey.get(key);
    if (!field) {
      return null;
    }
    const id = inputId(key);
    const value = typeof values[key] === "string" ? (values[key] as string) : "";
    return (
      <div key={key}>
        <label htmlFor={id} className="block font-medium">
          <LabelText field={field} />
        </label>
        {extra.hint}
        {extra.multiline ? (
          <textarea
            id={id}
            name={key}
            rows={3}
            className={cn(inputClass, "py-2")}
            value={value}
            onChange={(event) => set(key, event.target.value)}
            {...errorProps(key)}
          />
        ) : (
          <input
            id={id}
            name={key}
            type="text"
            inputMode={extra.inputMode}
            autoComplete="off"
            className={inputClass}
            value={value}
            onChange={(event) => set(key, event.target.value)}
            {...errorProps(key)}
          />
        )}
        <FieldError id={`${id}-error`} message={fieldErrors[key]} />
      </div>
    );
  }

  function choiceField(field: Field, disabled = false, note?: ReactNode) {
    const id = inputId(field.key);
    const value = typeof values[field.key] === "string" ? (values[field.key] as string) : "";
    if (field.kind === "choice") {
      return (
        <div key={field.key}>
          <label htmlFor={id} className="block font-medium">
            <LabelText field={field} />
          </label>
          <select
            id={id}
            name={field.key}
            className={inputClass}
            value={value}
            onChange={(event) => set(field.key, event.target.value)}
            {...errorProps(field.key)}
          >
            <option value="">{field.required ? "Choose one" : "Not sure"}</option>
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <FieldError id={`${id}-error`} message={fieldErrors[field.key]} />
        </div>
      );
    }
    const multiple = field.kind === "checkboxes";
    const ticked = Array.isArray(values[field.key]) ? (values[field.key] as string[]) : [];
    return (
      <fieldset key={field.key} {...groupProps(field.key)}>
        <legend className="font-medium">
          <LabelText field={field} />
        </legend>
        {note}
        <div className="mt-1 grid grid-cols-1 gap-x-3 sm:grid-cols-2">
          {field.options.map((option, index) => (
            <label
              key={option.value}
              className={cn(
                "flex min-h-11 items-center gap-2 rounded-md px-1",
                !disabled && "cursor-pointer hover:bg-muted",
              )}
            >
              <input
                id={index === 0 ? id : undefined}
                type={multiple ? "checkbox" : "radio"}
                name={field.key}
                value={option.value}
                className="size-5 accent-slate-700"
                disabled={disabled}
                checked={multiple ? ticked.includes(option.value) : value === option.value}
                onChange={(event) =>
                  multiple
                    ? toggle(field.key, option.value, event.target.checked)
                    : set(field.key, option.value)
                }
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
        <FieldError id={`${id}-error`} message={fieldErrors[field.key]} />
      </fieldset>
    );
  }

  const renderField = (field: Field): ReactNode => {
    if (field.key === "latitude" || field.key === "longitude") {
      return null;
    }
    if (field.key === "resourceType") {
      return choiceField(
        field,
        original !== null,
        original && (
          <p className="text-sm text-muted-foreground">
            The type cannot be changed in an edit: it is part of the place&apos;s record.
          </p>
        ),
      );
    }
    if (field.options.length > 0 || field.kind === "checkboxes") {
      return choiceField(field);
    }
    return textField(field.key, { multiline: field.kind === "textarea" });
  };

  const typeIndex = fields.findIndex((field) => field.key === "resourceType");
  const before = fields.slice(0, typeIndex + 1);
  const after = fields.slice(typeIndex + 1);

  return (
    <aside
      aria-labelledby={`${formId}-heading`}
      data-suggest-panel={original ? "edit" : "new"}
      className={cn(
        "absolute inset-x-0 bottom-0 z-20 max-h-[55dvh] overflow-y-auto rounded-t-2xl border-t border-border bg-background shadow-2xl",
        "sm:inset-x-auto sm:top-3 sm:right-14 sm:bottom-auto sm:max-h-[calc(100dvh-1.5rem)] sm:w-[26rem] sm:rounded-2xl sm:border",
      )}
    >
      <div className="sticky top-0 z-10 flex items-start gap-3 border-b border-border bg-background px-4 pt-4 pb-3">
        <h2
          id={`${formId}-heading`}
          ref={heading}
          tabIndex={-1}
          className="min-w-0 flex-1 text-lg leading-snug font-semibold"
        >
          {title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="-m-1 flex size-11 shrink-0 items-center justify-center rounded-full text-2xl leading-none hover:bg-muted"
          aria-label="Close the form"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      {status.state === "sent" || status.state === "unchanged" ? (
        <div
          className="space-y-3 px-4 py-4"
          role="status"
          data-suggestion-sent={status.state === "sent" ? status.id : ""}
        >
          {status.state === "sent" ? (
            <>
              <p className="font-semibold">
                {original
                  ? "Thanks. A maintainer will review your edit before it appears on the map."
                  : "Thanks. A maintainer will review your suggestion before it appears on the map."}
              </p>
              <p className="text-sm text-muted-foreground">
                Suggestion number <code className="text-foreground">{status.id}</code>
              </p>
            </>
          ) : (
            <p className="font-semibold">
              That place already has those details. Nothing was sent for review.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!original && (
              <button
                type="button"
                onClick={another}
                className="min-h-11 rounded-md bg-slate-800 px-4 text-white hover:bg-slate-700"
              >
                Suggest another place
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-md border border-border px-4 hover:bg-muted"
            >
              Close
            </button>
          </div>
        </div>
      ) : (
        <form
          noValidate
          onSubmit={submit}
          className="space-y-4 px-4 py-3"
          aria-describedby={`${formId}-intro`}
        >
          <p id={`${formId}-intro`} className="text-sm text-muted-foreground">
            A maintainer reviews every suggestion before it shows on the map. What you send may
            become public, so leave out anything personal.
          </p>

          {(summaryItems.length > 0 || failure) && (
            <div
              ref={summary}
              tabIndex={-1}
              role="alert"
              className="rounded-md border border-red-300 bg-red-50 p-3 text-red-900"
              data-suggestion-problems
            >
              {failure && <p className="font-semibold">{failure}</p>}
              {summaryItems.length > 0 && (
                <>
                  {!failure && <p className="font-semibold">Please check these:</p>}
                  <ul className="mt-1 list-disc pl-5 text-sm">
                    {summaryItems.map((item) =>
                      byKey.has(item.key) ? (
                        <li key={item.key}>
                          <a
                            className="underline"
                            href={`#${inputId(item.key)}`}
                            onClick={(event) => {
                              event.preventDefault();
                              document.getElementById(inputId(item.key))?.focus();
                            }}
                          >
                            {item.text}
                          </a>
                        </li>
                      ) : (
                        <li key={item.key}>{item.text}</li>
                      ),
                    )}
                  </ul>
                </>
              )}
            </div>
          )}

          {before.map(renderField)}

          <fieldset>
            <legend className="font-medium">
              The pin<span className="font-normal text-muted-foreground"> (required)</span>
            </legend>
            <p className="text-sm text-muted-foreground">
              Tap the map where the place is, or drag the red pin.
            </p>
            <div className="mt-1 grid grid-cols-2 gap-3">
              {(["latitude", "longitude"] as const).map((key) => (
                <div key={key}>
                  <label htmlFor={inputId(key)} className="block text-sm font-medium">
                    {byKey.get(key)?.label}
                  </label>
                  <input
                    id={inputId(key)}
                    name={key}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    className={inputClass}
                    value={typeof values[key] === "string" ? (values[key] as string) : ""}
                    onChange={(event) => set(key, event.target.value)}
                    {...errorProps(key)}
                  />
                </div>
              ))}
            </div>
            <FieldError id={errorId("latitude")} message={pinError} />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className="min-h-11 rounded-md border border-border px-3 text-sm hover:bg-muted"
                onClick={() => {
                  const center = mapCenter();
                  if (center) {
                    setPin(center);
                  }
                }}
              >
                Use the middle of the map
              </button>
              {"geolocation" in navigator && (
                <button
                  type="button"
                  className="min-h-11 rounded-md border border-border px-3 text-sm hover:bg-muted"
                  onClick={useMyLocation}
                >
                  Use my location
                </button>
              )}
            </div>
            {locating && (
              <p role="status" className="mt-1 text-sm text-muted-foreground">
                {locating}
              </p>
            )}
          </fieldset>

          {after.map(renderField)}

          {/* A box people never see or reach; scripts that fill every box fill it (src/lib/spam.ts). */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute size-px overflow-hidden opacity-0"
          >
            <label>
              Leave this empty
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={trap}
                onChange={(event) => setTrap(event.target.value)}
              />
            </label>
          </div>

          <div className="sticky bottom-0 -mx-4 flex gap-2 border-t border-border bg-background px-4 py-3">
            <button
              type="submit"
              disabled={status.state === "sending"}
              className="min-h-11 flex-1 rounded-md bg-slate-800 px-4 font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
            >
              {status.state === "sending" ? "Sending…" : "Send for review"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-md border border-border px-4 hover:bg-muted"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </aside>
  );
}
