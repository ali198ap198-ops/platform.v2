import { useEffect, useState } from "react";
import { Camera, Trash2, X } from "lucide-react";
import type { ApiRequest, WorkshopUser } from "../shared/types";
import { userLabel, type UserDirectory } from "../shared/utils";
import { PHOTO_KINDS, PHOTO_KIND_LABELS, photoPath } from "../shared/jobLogic";
import type { JobPhoto, PhotoKind } from "../shared/jobTypes";
import type { PendingPhoto } from "../offline/projection";

// A photo still on the phone, shown from the file itself.
function PendingPhotoImage({ photo }: { photo: PendingPhoto }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(photo.file);
    // The URL exists only once created; it is released with the photo.
    const frame = requestAnimationFrame(() => setUrl(objectUrl));
    return () => {
      cancelAnimationFrame(frame);
      URL.revokeObjectURL(objectUrl);
    };
  }, [photo.file]);
  const label = photo.caption ?? PHOTO_KIND_LABELS[photo.kind as PhotoKind] ?? "Foto";
  if (!url) return <span className="photo-loading" aria-label={`Visar ${label}`} />;
  return <img src={url} alt={label} />;
}

// The photo, fetched with the session (the file is not public) and shown
// from a local URL that is released again when it is no longer shown.
export function PhotoImage({ apiRequest, photo, className }: { apiRequest: ApiRequest; photo: JobPhoto; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // A photo never changes, so it is fetched once per photo, not again
  // each time the job is reloaded.
  const path = photoPath(photo);
  useEffect(() => {
    let cancelled = false;
    let objectUrl = "";
    (apiRequest(path) as Promise<Blob>)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [apiRequest, path]);
  const label = photo.caption ?? PHOTO_KIND_LABELS[photo.kind];
  if (failed) return <span className={`photo-missing ${className ?? ""}`}>Bilden kunde inte visas</span>;
  if (!url) return <span className={`photo-loading ${className ?? ""}`} aria-label={`Hämtar ${label}`} />;
  return <img src={url} alt={label} className={className} width={photo.width} height={photo.height} />;
}

type ThumbProps = { apiRequest: ApiRequest; photos: JobPhoto[] };

// Small photos in a row; one opens large on top of the page.
export function PhotoStrip({ apiRequest, photos, onRemove }: ThumbProps & { onRemove?: (photo: JobPhoto) => boolean | undefined }) {
  const [open, setOpen] = useState<JobPhoto | null>(null);
  return (
    <>
      <ul className="photo-strip">
        {photos.map((photo) => (
          <li key={photo.id}>
            <button type="button" className="photo-thumb" onClick={() => setOpen(photo)}>
              <PhotoImage apiRequest={apiRequest} photo={photo} />
              <span>{PHOTO_KIND_LABELS[photo.kind]}</span>
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <div className="photo-viewer" role="dialog" aria-modal="true" aria-label={open.caption ?? PHOTO_KIND_LABELS[open.kind]}>
          <div className="photo-viewer-head">
            <strong>
              {PHOTO_KIND_LABELS[open.kind]}
              {open.caption ? `: ${open.caption}` : ""}
            </strong>
            <span className="job-row">
              {onRemove && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Ta bort bilden"
                  onClick={() => {
                    if (onRemove(open)) setOpen(null);
                  }}
                >
                  <Trash2 size={20} />
                </button>
              )}
              <button type="button" className="icon-button" aria-label="Stäng" onClick={() => setOpen(null)}>
                <X size={22} />
              </button>
            </span>
          </div>
          <PhotoImage apiRequest={apiRequest} photo={open} className="photo-large" />
        </div>
      )}
    </>
  );
}

type Props = {
  apiRequest: ApiRequest;
  photos: JobPhoto[];
  // Photos taken while offline, sent when there is a connection.
  pending?: PendingPhoto[];
  mayAdd: boolean;
  mayRemoveAny: boolean;
  busy: boolean;
  currentUser: WorkshopUser;
  directory: UserDirectory;
  onAdd: (file: File, kind: PhotoKind, caption: string | null) => Promise<boolean>;
  onRemove: (photo: JobPhoto) => void;
};

// Photos of damage, the nameplate and the finished work: taken with the
// phone's camera, kept with the work order and the machine card.
function JobPhotos({ apiRequest, photos, pending = [], mayAdd, mayRemoveAny, busy, currentUser, directory, onAdd, onRemove }: Props) {
  const [kind, setKind] = useState<PhotoKind>("damage");
  const [caption, setCaption] = useState("");

  if (!mayAdd && photos.length === 0 && pending.length === 0) return null;
  const latest = photos.at(-1);
  const mayRemove = (photo: JobPhoto) => mayAdd && (mayRemoveAny || photo.user_id === currentUser.id);
  return (
    <section className="job-card">
      <h2>Foton ({photos.length + pending.length})</h2>
      {pending.length > 0 && (
        <ul className="photo-strip">
          {pending.map((photo) => (
            <li key={photo.id}>
              <span className="photo-thumb">
                <PendingPhotoImage photo={photo} />
                <span className="pending-tag">Väntar på täckning</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {photos.length > 0 && (
        <PhotoStrip
          apiRequest={apiRequest}
          photos={photos}
          onRemove={(photo) => {
            if (!mayRemove(photo)) return false;
            onRemove(photo);
            return true;
          }}
        />
      )}
      {latest && (
        <p className="job-note">
          Senaste: {PHOTO_KIND_LABELS[latest.kind]} · {userLabel(latest.user_id, currentUser, directory)}
        </p>
      )}
      {mayAdd && (
        <div className="photo-form">
          {/* Most photos need no more than a tap; the kind and a caption are
              there for those who want them. */}
          <details className="fold">
            <summary>
              Typ: {PHOTO_KIND_LABELS[kind]}
              {caption.trim() ? ` · ${caption.trim()}` : " · lägg till bildtext"}
            </summary>
          <div className="segmented" role="radiogroup" aria-label="Vad bilden visar">
            {PHOTO_KINDS.map((option) => (
              <label key={option} className={kind === option ? "selected" : ""}>
                <input
                  type="radio"
                  name="photo-kind"
                  value={option}
                  checked={kind === option}
                  onChange={() => setKind(option)}
                />
                {PHOTO_KIND_LABELS[option]}
              </label>
            ))}
          </div>
          <label className="job-field">
            <span>Bildtext (valfri)</span>
            <input value={caption} maxLength={500} onChange={(event) => setCaption(event.target.value)} />
          </label>
          </details>
          <label className={`button primary photo-take ${busy ? "disabled" : ""}`}>
            <Camera size={20} /> Ta foto
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              capture="environment"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                void onAdd(file, kind, caption.trim() || null).then((saved) => {
                  if (saved) setCaption("");
                });
              }}
            />
          </label>
          <p className="job-note">Bilden syns även på maskinkortet.</p>
        </div>
      )}
    </section>
  );
}

export default JobPhotos;
