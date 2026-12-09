/**
 * Cliente de subida binaria directa para adjuntos de ORION (`/api/chat-attachments`).
 * Envía el archivo sin codificación base64 en JSON, evitando ~33% de sobrecarga en
 * red/memoria para PDFs, imágenes, audio y libros Excel (.xlsx).
 */
export async function uploadOrionAttachment({ file, type, signal = null, fetchImpl = fetch }) {
  const mime = String(type || file?.type || 'application/octet-stream').toLowerCase().split(';')[0].trim();
  const filename = encodeURIComponent(file?.name || 'archivo');
  const response = await fetchImpl('/api/chat-attachments', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': mime,
      'X-File-Name': filename,
    },
    body: file,
    ...(signal ? { signal } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.attachment?.id) {
    throw new Error(data.error || `No se pudo subir ${file?.name || 'el archivo'}.`);
  }
  return data.attachment;
}
