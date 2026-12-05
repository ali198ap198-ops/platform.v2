import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { BrowserMultiFormatReader, type IScannerControls } from "@zxing/browser";

type Props = {
  onCode: (code: string) => void;
  onClose: () => void;
};

// Reads a barcode or QR code with the camera. If the camera cannot be used
// (no camera, permission denied, insecure page), a photo can be taken
// instead and is read the same way.
function BarcodeScanner({ onCode, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);

  useEffect(() => {
    const reader = new BrowserMultiFormatReader();
    let controls: IScannerControls | null = null;
    let done = false;

    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Kameran kan inte användas här. Ta ett foto av koden i stället.");
      return;
    }

    reader
      .decodeFromVideoDevice(undefined, videoRef.current ?? undefined, (result, _err, ctl) => {
        if (result && !done) {
          done = true;
          ctl.stop();
          onCode(result.getText());
        }
      })
      .then((ctl) => {
        controls = ctl;
        if (done) ctl.stop();
      })
      .catch(() => {
        setError("Kameran gick inte att starta. Ta ett foto av koden i stället.");
      });

    return () => {
      done = true;
      controls?.stop();
    };
  }, [onCode]);

  async function readPhoto(file: File) {
    setReading(true);
    setError("");
    const url = URL.createObjectURL(file);
    try {
      const result = await new BrowserMultiFormatReader().decodeFromImageUrl(url);
      onCode(result.getText());
    } catch {
      setError("Ingen kod hittades i bilden. Gå närmare och försök igen, eller skriv numret.");
    } finally {
      URL.revokeObjectURL(url);
      setReading(false);
    }
  }

  return (
    <div className="scanner" role="dialog" aria-modal="true" aria-label="Skanna streckkod">
      <div className="scanner-box">
        <div className="scanner-head">
          <strong>Rikta kameran mot streckkoden</strong>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Stäng">
            <X size={22} />
          </button>
        </div>
        <video ref={videoRef} className="scanner-video" muted playsInline />
        {error && <p className="job-error">{error}</p>}
        <label className="button secondary scanner-photo">
          {reading ? "Läser bilden..." : "Ta ett foto i stället"}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void readPhoto(file);
            }}
          />
        </label>
      </div>
    </div>
  );
}

export default BarcodeScanner;
