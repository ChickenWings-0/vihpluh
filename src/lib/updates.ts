/** What the update check says, in words: the Settings row and the toast use the same ones. */
import type { UpdateStatus } from "@/ipc/bindings/UpdateStatus";

export function updateHeadline({ current, latest, available, checkedAt }: UpdateStatus): string {
  if (available) return `vihpluh ${latest} is available`;
  if (checkedAt === null) return `You have version ${current}`;
  return `You have the latest version, ${current}`;
}

const dateAndTime = (unixSeconds: number) =>
  new Date(unixSeconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export function updateDetail(
  { current, available, checkedAt }: UpdateStatus,
  format: (unixSeconds: number) => string = dateAndTime,
): string {
  if (checkedAt === null) return "Not checked yet.";
  const checked = `Last checked ${format(checkedAt)}.`;
  return available ? `You have ${current}. ${checked}` : checked;
}
