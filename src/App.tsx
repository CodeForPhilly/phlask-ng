import { Suspense, lazy } from "react";
import { Link, Navigate, Route, Routes } from "react-router";
import { StaticNote } from "@/components/StaticNote.tsx";
import { MapPage } from "@/pages/MapPage.tsx";

// The review screens, loaded when first opened. A static build has none: the
// condition is a constant there, so the bundler drops them and every
// submissions call with them (specs/behaviors/suggestions.md § The static site).
const ReviewList =
  import.meta.env.VITE_DATA_MODE === "static"
    ? null
    : lazy(async () => ({ default: (await import("@/pages/ReviewPages.tsx")).ReviewListPage }));
const ReviewDetail =
  import.meta.env.VITE_DATA_MODE === "static"
    ? null
    : lazy(async () => ({ default: (await import("@/pages/ReviewPages.tsx")).ReviewDetailPage }));

function StaticReview() {
  return (
    <main className="mx-auto max-w-xl px-4 py-8">
      <h1 className="mb-3 text-2xl font-semibold">Suggestions to review</h1>
      <StaticNote />
      <p className="mt-4">
        <Link className="underline" to="/">
          Back to the map
        </Link>
      </p>
    </main>
  );
}

const loading = (
  <p role="status" className="p-4">
    Loading…
  </p>
);

export default function App() {
  return (
    <Routes>
      <Route index element={<MapPage />} />
      <Route
        path="review"
        element={
          ReviewList ? (
            <Suspense fallback={loading}>
              <ReviewList />
            </Suspense>
          ) : (
            <StaticReview />
          )
        }
      />
      <Route
        path="review/:id"
        element={
          ReviewDetail ? (
            <Suspense fallback={loading}>
              <ReviewDetail />
            </Suspense>
          ) : (
            <StaticReview />
          )
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
