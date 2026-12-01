/**
 * MP4 "fast start".
 *
 * Instagram requires the `moov` box (the index) before the media data. Several
 * editors, CapCut among them, write it at the end. Moving it forward only means
 * shifting the chunk offsets it contains — nothing is re-encoded.
 */

interface Box {
  type: string;
  start: number;
  size: number;
}

// Boxes between `moov` and the chunk offset tables.
const CONTAINERS = new Set(["trak", "mdia", "minf", "stbl"]);

function readType(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

async function readTopLevelBoxes(file: Blob): Promise<Box[]> {
  const boxes: Box[] = [];
  let start = 0;

  while (start + 8 <= file.size) {
    const header = new DataView(
      await file.slice(start, start + 16).arrayBuffer()
    );
    let size = header.getUint32(0);
    if (size === 1 && header.byteLength >= 16) {
      size = Number(header.getBigUint64(8));
    } else if (size === 0) {
      size = file.size - start;
    }
    if (size < 8 || start + size > file.size) {
      throw new Error("Not a valid MP4/MOV file");
    }
    boxes.push({ type: readType(header, 4), start, size });
    start += size;
  }

  return boxes;
}

/** Rewrite every stco/co64 entry among the boxes spanning [from, to). */
function shiftOffsets(
  view: DataView,
  from: number,
  to: number,
  shift: (offset: number) => number
): void {
  let position = from;

  while (position + 8 <= to) {
    const size = view.getUint32(position);
    const type = readType(view, position + 4);
    if (size < 8 || position + size > to) {
      throw new Error("Unsupported MP4 index");
    }

    if (CONTAINERS.has(type)) {
      shiftOffsets(view, position + 8, position + size, shift);
    } else if (type === "stco" || type === "co64") {
      // size, type, version+flags, entry count, entries
      const count = view.getUint32(position + 12);
      const width = type === "stco" ? 4 : 8;
      for (let i = 0; i < count; i++) {
        const entry = position + 16 + i * width;
        if (width === 4) {
          const next = shift(view.getUint32(entry));
          if (next > 0xffffffff) throw new Error("Unsupported MP4 index");
          view.setUint32(entry, next);
        } else {
          view.setBigUint64(
            entry,
            BigInt(shift(Number(view.getBigUint64(entry))))
          );
        }
      }
    } else if (type === "cmov") {
      throw new Error("Compressed MP4 index is not supported");
    }

    position += size;
  }
}

/**
 * Return `file` with its index ahead of the media data. The same object comes
 * back when nothing needs to move.
 */
export async function toFastStart(file: Blob): Promise<Blob> {
  const boxes = await readTopLevelBoxes(file);
  const moov = boxes.find((box) => box.type === "moov");
  const mdat = boxes.find((box) => box.type === "mdat");
  if (!moov || !mdat) throw new Error("Not a valid MP4/MOV file");
  if (moov.start < mdat.start) return file;

  const index = await file
    .slice(moov.start, moov.start + moov.size)
    .arrayBuffer();
  // Only data between the new and old position of `moov` moves down.
  shiftOffsets(new DataView(index), 8, index.byteLength, (offset) =>
    offset >= mdat.start && offset < moov.start ? offset + moov.size : offset
  );

  return new Blob(
    [
      file.slice(0, mdat.start),
      index,
      file.slice(mdat.start, moov.start),
      file.slice(moov.start + moov.size),
    ],
    { type: file.type }
  );
}
