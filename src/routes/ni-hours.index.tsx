import { createFileRoute } from "@tanstack/react-router";
import { NiHoursPanel } from "@/components/app/NiHoursPanel";
import { RequireView } from "@/components/app/RequireView";

export const Route = createFileRoute("/ni-hours/")({
  head: () => ({ meta: [{ title: "NI Weekly Hours — LedgerFlow" }] }),
  component: () => (
    <RequireView module="niHours">
      <NiHoursPanel />
    </RequireView>
  ),
});
