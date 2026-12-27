import type { VideoMetadata } from "@/lib/video/metadata"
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

export const prepareFileReference = async (file: File, path: string, video?: VideoMetadata): Promise<AttachedFile> => {
  const note = new File([fileReferenceNoteText(path, formatFileSize(file.size), video)], file.name, { type: "text/plain" })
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

export const prepareSavedCopyNote = async (attached: AttachedFile, path: string, video?: VideoMetadata): Promise<AttachedFile> => {
  const note = new File(
    [savedFileNoteText(attached.filename, path, "The same file is attached to this message.", video)],
    attached.filename,
    { type: "text/plain" },
  )
  return {
    id: `${attached.id}-saved-copy`,
    file: note,
    dataUrl: await readFileAsDataUrl(note, PATH_NOTE_MEDIA_TYPE),
    mimeType: "text/plain",
    filename: attached.filename,
    size: video?.sizeBytes ?? note.size,
    source: "local",
    agentPath: path,
    serverPath: path,
  }
}

const FILE_URI_PREFIX = "file://"
const encodeFilePath = (filepath: string): string => {
  let normalized = filepath.replace(/\\/g, "/")
  if (/^[A-Za-z]:/.test(normalized)) {
    normalized = `/${normalized}`
  }
  return normalized
    .split("/")
    .map((segment, index) => {
      if (index === 1 && /^[A-Za-z]:$/.test(segment)) return segment
      return encodeURIComponent(segment)
    })
    .join("/")
}

export const toFileUrl = (filepath: string): string => {
  const normalized = filepath.replace(/\\/g, "/").trim()
  if (normalized.toLowerCase().startsWith(FILE_URI_PREFIX)) {
    return normalized
  }
  return `${FILE_URI_PREFIX}${encodeFilePath(normalized)}`
}
