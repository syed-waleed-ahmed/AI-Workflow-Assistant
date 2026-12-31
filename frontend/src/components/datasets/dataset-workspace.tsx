"use client";

import { MessagesSquare, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { ResourceError } from "@/components/common/resource-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isMissing } from "@/lib/api/client";
import { useDataset } from "@/lib/query/hooks";
import { kindLabel } from "./badges";
import { ColumnProfiles } from "./column-profiles";
import { DataPreview } from "./data-preview";
import { DatasetAnalyses } from "./dataset-analyses";
import { DatasetFacts, isRunTable } from "./dataset-facts";
import { DeleteDatasetDialog } from "./delete-dataset-dialog";
import { QualitySection } from "./quality-section";
import { RenameDatasetDialog } from "./rename-dialog";
import { SuggestedQuestions } from "./suggested-questions";

function WorkspaceSkeleton() {
  return (
    <PageContainer>
      <LoadingRegion label="Loading the dataset" className="space-y-6">
        <div className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-1/2" />
        </div>
        <Skeleton className="h-16 w-full" />
        <div className="grid gap-10 lg:grid-cols-2">
          <Skeleton className="h-56" />
          <Skeleton className="h-56" />
        </div>
        <Skeleton className="h-64 w-full" />
      </LoadingRegion>
    </PageContainer>
  );
}

/** Everything about one dataset: file facts, quality, column profiles, a data preview and actions. */
export function DatasetWorkspace({ datasetId }: { datasetId: string }) {
  const router = useRouter();
  const dataset = useDataset(datasetId);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  if (dataset.isPending) return <WorkspaceSkeleton />;
  if (dataset.isLoadingError || isMissing(dataset.error)) {
    return (
      <ResourceError
        query={dataset}
        noun="dataset"
        back={{ href: "/app/datasets", label: "Back to datasets" }}
      />
    );
  }

  const data = dataset.data;
  const profile = data.profile;
  const kinds = Object.entries(profile.kind_counts).filter(([, count]) => count > 0);

  return (
    <PageContainer>
      <PageHeader
        back={{ href: "/app/datasets", label: "Datasets" }}
        title={data.name}
        description={
          isRunTable(data) ? (
            "The result of a step in a run. It is deleted some days after the run."
          ) : (
            <span className="break-all">
              {data.original_filename}
              {data.sheet_name ? `, sheet “${data.sheet_name}”` : ""}
            </span>
          )
        }
        actions={
          <>
            <Button size="sm" asChild>
              <Link href={`/app/analyses/new?dataset=${data.id}`}>
                <MessagesSquare aria-hidden="true" />
                Analyse
              </Link>
            </Button>
            <Button variant="outline" size="sm" onClick={() => setRenameOpen(true)}>
              <Pencil aria-hidden="true" />
              Rename
            </Button>
            <Button variant="destructive-outline" size="sm" onClick={() => setDeleteOpen(true)}>
              <Trash2 aria-hidden="true" />
              Delete
            </Button>
          </>
        }
      />

      <DatasetFacts dataset={data} />

      <div className="grid gap-10 lg:grid-cols-2 lg:gap-0 lg:divide-x lg:divide-border">
        <div className="min-w-0 lg:pr-8">
          <QualitySection dataset={data} />
        </div>
        <div className="min-w-0 lg:pl-8">
          <SuggestedQuestions datasetId={data.id} />
        </div>
      </div>

      <Tabs defaultValue="columns" className="pt-2">
        <TabsList aria-label="Dataset details">
          <TabsTrigger value="columns">
            Columns
            <span className="tabular text-xs font-normal text-muted-foreground">
              {profile.columns.length}
            </span>
          </TabsTrigger>
          <TabsTrigger value="preview">Data preview</TabsTrigger>
          <TabsTrigger value="analyses">Analyses</TabsTrigger>
        </TabsList>
        <TabsContent value="columns" className="space-y-3">
          <h2 className="sr-only">Columns</h2>
          {kinds.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5" aria-label="Column kinds">
              {kinds.map(([kind, count]) => (
                <li key={kind}>
                  <Badge tone="outline" className="tabular">
                    {count} {kindLabel(kind).toLowerCase()}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
          <ColumnProfiles columns={profile.columns} rowCount={profile.row_count} />
        </TabsContent>
        <TabsContent value="preview">
          <h2 className="sr-only">Data preview</h2>
          <DataPreview datasetId={data.id} />
        </TabsContent>
        <TabsContent value="analyses">
          <h2 className="sr-only">Analyses of this dataset</h2>
          <DatasetAnalyses datasetId={data.id} />
        </TabsContent>
      </Tabs>

      <RenameDatasetDialog dataset={data} open={renameOpen} onOpenChange={setRenameOpen} />
      <DeleteDatasetDialog
        dataset={deleteOpen ? data : null}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => router.push("/app/datasets")}
      />
    </PageContainer>
  );
}
