import type { PropertyAssignment, SourceFile } from "typescript";

interface ArchiveField {
  text: string;
  node: PropertyAssignment;
  sf: SourceFile;
}

export function parseArchive(text: string): Array<{
  ts: ArchiveField;
  label: ArchiveField;
  commit?: ArchiveField;
  detail?: ArchiveField;
}>;
export function readShippedFiles(archivePath: string): Array<{
  path: string;
  source: string;
  item: { ts: string; label: string; commit: string; detail?: string };
}>;
export function shippedTotal(root: string): number;
