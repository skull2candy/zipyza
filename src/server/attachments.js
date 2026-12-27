import { randomUUID } from "node:crypto";
import { AppError, isObject } from "../domain/model.js";

const REF = /^\/api\/evidence\/([0-9a-f-]{36})$/i;
const DATA = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

function matchesType(bytes, type) {
  if (type === "image/png")
    return bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (type === "image/jpeg")
    return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  );
}

export async function storeImages(connection, value, seen = new Map()) {
  if (Array.isArray(value)) {
    for (const child of value) await storeImages(connection, child, seen);
  } else if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      const image = key === "proof" || key === "logo";
      if (image && typeof child === "string" && child) {
        if (REF.test(child)) {
          const id = REF.exec(child)[1];
          const { rows } = await connection.query(
            "SELECT id FROM zipyza_app.attachments WHERE id=$1",
            [id],
          );
          if (!rows.length)
            throw new AppError("A referenced attachment is missing");
          continue;
        }
        const match = DATA.exec(child);
        if (!match || child.length > (key === "logo" ? 140000 : 680000))
          throw new AppError(
            "Choose a PNG, JPEG, or WebP within the displayed upload limit",
          );
        const bytes = Buffer.from(match[2], "base64");
        if (!matchesType(bytes, match[1]))
          throw new AppError("The selected image does not match its file type");
        if (!seen.has(child)) {
          const id = randomUUID();
          await connection.query(
            "INSERT INTO zipyza_app.attachments(id,media_type,content) VALUES($1,$2,$3)",
            [id, match[1], match[2]],
          );
          seen.set(child, "/api/evidence/" + id);
        }
        value[key] = seen.get(child);
      } else if (typeof child === "object")
        await storeImages(connection, child, seen);
    }
  }
  return value;
}

export async function imageById(db, id) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw new AppError("Attachment unavailable", 404);
  const { rows } = await db.query(
    "SELECT media_type,content FROM zipyza_app.attachments WHERE id=$1",
    [id],
  );
  return rows[0] || null;
}

export async function embedImages(db, value, seen = new Map()) {
  if (Array.isArray(value)) {
    for (const child of value) await embedImages(db, child, seen);
  } else if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      const match =
        (key === "proof" || key === "logo") &&
        typeof child === "string" &&
        REF.exec(child);
      if (match) {
        const id = match[1];
        if (!seen.has(id)) {
          const image = await imageById(db, id);
          if (!image)
            throw new AppError("A saved attachment could not be exported", 409);
          seen.set(id, "data:" + image.media_type + ";base64," + image.content);
        }
        value[key] = seen.get(id);
      } else if (typeof child === "object") await embedImages(db, child, seen);
    }
  }
  return value;
}
