import type { AttachedFile } from "@/stores/types/sessionTypes"
import { fileReferenceNoteText, PATH_NOTE_MEDIA_TYPE, savedFileNoteText } from "./attachment-files"
import { formatFileSize } from "@/lib/fileSize"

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

export const prepareBinaryAttachment = async (file: File, inline = true): Promise<AttachedFile> => {
  const mimeType = file.type.split(";", 1)[0]?.trim() || "application/octet-stream"
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    file,
    dataUrl: inline ? await readFileAsDataUrl(file, mimeType) : "",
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

export const getDataUrlByteSize = (url: string): number => {
  if (!url.startsWith("data:")) return 0
  const commaIndex = url.indexOf(",")
  if (commaIndex < 0) return 0
  const metadata = url.slice(0, commaIndex).toLowerCase()
  const payload = url.slice(commaIndex + 1)
  if (!metadata.endsWith(";base64")) return 0
  let padding = 0
  if (payload.endsWith("==")) {
    padding = 2
  } else if (payload.endsWith("=")) {
    padding = 1
  }
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
}
