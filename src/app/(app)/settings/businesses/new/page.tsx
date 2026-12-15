import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card, CardBody, PageHeader } from "@/components/ui/layout";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { DEFAULT_TIME_ZONE, listTimeZones } from "@/lib/schedule";
import { NewBusinessForm } from "../business-forms";

export const metadata: Metadata = { title: "Add business" };

export default async function NewBusinessPage() {
  const session = await requireSession();
  if (!can(session.role, "settings")) redirect("/settings");

  return (
    <>
      <PageHeader
        title="Add business"
        description="Each business has its own contacts, lists, templates, campaigns and reports, and sends through its own email provider."
      />
      <Card className="max-w-4xl">
        <CardBody>
          <NewBusinessForm zones={listTimeZones()} defaultTimeZone={DEFAULT_TIME_ZONE} />
        </CardBody>
      </Card>
    </>
  );
}
