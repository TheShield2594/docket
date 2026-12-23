"use client";

import { useRouter } from "next/navigation";
import { PickFiles } from "@/components/upload";
import { sendFile } from "@/lib/send-file";

export function ImportCsv({ id, className }: { id?: string; className?: string }) {
  const router = useRouter();
  return (
    <PickFiles
      accept=".csv,.tsv,text/csv"
      {...(className ? { className } : {})}
      onFile={async (f) => {
        const made = await sendFile<{ id: string; rows: number }>(`/api/databases/import?${new URLSearchParams(id ? { id } : { name: f.name })}`, f);
        if (id) router.refresh();
        else router.push(`/databases/${made.id}`);
        return `Imported ${made.rows === 1 ? "1 row" : `${made.rows} rows`}.`;
      }}
    >
      Import CSV
    </PickFiles>
  );
}
