import type { AttachedFile } from "@/stores/types/sessionTypes"
import { fileReferenceNoteText, PATH_NOTE_MEDIA_TYPE, savedFileNoteText } from "./attachment-files"
import { formatFileSize } from "@/lib/fileSize"
import { opencodeClient } from "@/lib/opencode/client"

export const readFileAsDataUrl = (file: File, mime: string): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => {
    const value = typeof reader.result === "string" ? reader.result : ""
    const commaIndex = value.indexOf(",")
    resolve(commaIndex === -1 ? value : `data:${mime};base64,${value.slice(commaIndex + 1)}`)
  }
  reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"))
  reader.onabort = () => reject(new Error("File read aborted"))
  reader.readAsDataURL(file)
})

export const prepareBinaryAttachment = async (file: File): Promise<AttachedFile> => {
  const mimeType = file.type.split(";", 1)[0]?.trim() || "application/octet-stream"
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    file,
    dataUrl: await readFileAsDataUrl(file, mimeType),
    mimeType,
    filename: file.name,
    size: file.size,
    source: "local",
  }
}

export const prepareFileReference = async (file: File, path: string): Promise<AttachedFile> => {
  const note = new File([fileReferenceNoteText(path, formatFileSize(file.size))], file.name, { type: "text/plain" })
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    file: note,
    dataUrl: await readFileAsDataUrl(note, PATH_NOTE_MEDIA_TYPE),
    mimeType: "text/plain",
    filename: file.name,
    size: file.size,
    source: "local",
    agentPath: path,
    serverPath: path,
  }
}

export const prepareSavedCopyNote = async (attached: AttachedFile, path: string): Promise<AttachedFile> => {
  const note = new File(
    [savedFileNoteText(attached.filename, path, "The same file is attached to this message.")],
    attached.filename,
    { type: "text/plain" },
  )
  return {
    id: `${attached.id}-saved-copy`,
    file: note,
    dataUrl: await readFileAsDataUrl(note, PATH_NOTE_MEDIA_TYPE),
    mimeType: "text/plain",
    filename: attached.filename,
    size: note.size,
    source: "local",
    agentPath: path,
    serverPath: path,
  }
}

export const saveWhereOpenCodeRuns = async (
  file: File,
  directory: string | undefined,
  isCurrentRuntime: () => boolean,
): Promise<string | null> => {
  try {
    const [result] = await opencodeClient.writeOpenCodeTempFiles(directory, [
      { filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()) },
    ], { isCurrentRuntime })
    if (result && "path" in result) return result.path
    if (result) console.warn("[chat] Saving an attachment failed", result.error.name)
  } catch (error) {
    console.warn("[chat] Saving an attachment failed", error instanceof Error ? error.name : "unknown")
  }
  return null
}
