import type { RefObject } from 'react'
import type { SheetItem } from './AgentsSheet'
import { Icon } from './agentsSidebar/bits'

// Attaching to the message box (Agents.tsx): what the choices are called, and the file inputs behind
// the ones that come from the device. Touch screens get Camera, Photo library and Browse files next
// to the two places in MvL OS; a computer keeps one "From this computer" for all its files.

/** A phone's own pictures come from these two; `files` is any file, on every device. */
export type DeviceSource = 'camera' | 'library' | 'files'

/** What the attached file says it came from (its tooltip, and what the agent reads). */
export const DEVICE_SOURCE: Record<DeviceSource, string> = { camera: 'Camera', library: 'Photo library', files: 'This device' }

export type AttachActions = {
  device: (from: DeviceSource) => void
  /** The Photos app's libraries (PhotoPicker.tsx) */
  photos: () => void
  /** Missing without Seafile linked */
  seafile?: () => void
}

/** The attach sheet of a touch screen: the device first, then MvL OS's own libraries under their own heading. */
export const touchAttachItems = (a: AttachActions): SheetItem[] => [
  { separator: true, heading: 'On this device' },
  { label: 'Camera', hint: 'Take a photo now', icon: <Icon name="camera" size={18} />, onSelect: () => a.device('camera') },
  { label: 'Photo library', hint: 'Pick one or more photos', icon: <Icon name="studio" size={18} />, onSelect: () => a.device('library') },
  { label: 'Browse files', hint: 'PDFs, text files and pictures', icon: <Icon name="clip" size={18} />, onSelect: () => a.device('files') },
  { separator: true, heading: 'In MvL OS' },
  { label: 'MvL Photos', hint: 'Albums from your linked photo libraries', icon: <Icon name="album" size={18} />, onSelect: a.photos },
  ...(a.seafile ? [{ label: 'Seafile', hint: 'Files in your Seafile libraries', icon: <Icon name="folder" size={18} />, onSelect: a.seafile }] : []),
]

/** The same choices with a mouse, as menu items; `verb` starts each one ("From", or "Attach from" in the text field's menu). */
export const mouseAttachItems = (a: AttachActions, verb: string): SheetItem[] => [
  { label: `${verb} this computer…`, onSelect: () => a.device('files') },
  { label: `${verb} MvL Photos…`, onSelect: a.photos },
  ...(a.seafile ? [{ label: `${verb} Seafile…`, onSelect: a.seafile }] : []),
]

export type DeviceInputRefs = Record<DeviceSource, RefObject<HTMLInputElement | null>>

/**
 * The inputs themselves. What they open is the system's: `capture` is the camera app on a phone,
 * `image/*` its photo picker (iOS shows its own short menu), no `accept` its file browser. The
 * native Android app answers the same three in CloudActivity (FileChoice.java).
 */
export function DeviceInputs({ refs, onPick }: { refs: DeviceInputRefs; onPick: (from: DeviceSource, files: File[]) => void }) {
  const props = (from: DeviceSource) => ({
    ref: refs[from],
    type: 'file',
    hidden: true,
    'data-attach': from,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      // Copied first: emptying the input (so the same file can be picked again) empties its list.
      const files = [...(e.target.files ?? [])]
      e.target.value = ''
      if (files.length) onPick(from, files)
    },
  })
  return (
    <>
      <input {...props('files')} multiple />
      <input {...props('library')} accept="image/*" multiple />
      <input {...props('camera')} accept="image/*" capture="environment" />
    </>
  )
}
