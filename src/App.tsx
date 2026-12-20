import { Navigate, Route, Routes } from "react-router";
import { MapPage } from "@/pages/MapPage.tsx";

export default function App() {
  return (
    <Routes>
      <Route index element={<MapPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
