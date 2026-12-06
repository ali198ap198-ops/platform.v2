import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Flashlight, FlashlightOff, X } from "lucide-react";
import { BrowserMultiFormatReader, type IScannerControls } from "@zxing/browser";

type Props = {
  onCode: (code: string) => void;
  onClose: () => void;
};

// Reads a barcode or QR code with the camera, with the torch on where the
// phone has one and it is dark. If the camera cannot be used
// (no camera, permission denied, insecure page), a photo can be taken
// instead and is read the same way.
// Browsers offer the camera only on secure pages (https or localhost).
function cameraAvailable(): boolean {
  return Boolean(navigator.mediaDevices?.getUserMedia);
}

function BarcodeScanner({ onCode, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(() =>
    cameraAvailable() ? "" : "Kameran kan inte användas här. Ta ett foto av koden i stället."
  );
  const [reading, setReading] = useState(false);
  // The torch, where the camera has one (most phones' back cameras).
  const [torch, setTorch] = useState<{ on: boolean; switch: (on: boolean) => Promise<void> } | null>(null);
  // The latest onCode, without restarting the camera when it changes.
  const codeRead = useEffectEvent((code: string) => onCode(code));

  // The camera runs while the scanner is open.
  useEffect(() => {
    if (!cameraAvailable()) return;
    const reader = new BrowserMultiFormatReader();
    let controls: IScannerControls | null = null;
    let done = false;

    reader
      .decodeFromVideoDevice(undefined, videoRef.current ?? undefined, (result, _err, ctl) => {
        if (result && !done) {
          done = true;
          ctl.stop();
          codeRead(result.getText());
        }
      })
      .then((ctl) => {
        controls = ctl;
        if (done) {
          ctl.stop();
          return;
        }
        const switchTorch = ctl.switchTorch;
        if (switchTorch) setTorch({ on: false, switch: (on) => switchTorch(on) });
      })
      .catch(() => {
        setError("Kameran gick inte att starta. Ta ett foto av koden i stället.");
      });

    return () => {
      done = true;
      controls?.stop();
    };
  }, []);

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
          <span className="job-row">
            {torch && (
              <button
                type="button"
                className={`icon-button ${torch.on ? "on" : ""}`}
                aria-pressed={torch.on}
                aria-label={torch.on ? "Släck ficklampan" : "Tänd ficklampan"}
                onClick={() => {
                  const on = !torch.on;
                  torch
                    .switch(on)
                    .then(() => setTorch({ ...torch, on }))
                    .catch(() => setTorch(null));
                }}
              >
                {torch.on ? <FlashlightOff size={22} /> : <Flashlight size={22} />}
              </button>
            )}
            <button type="button" className="icon-button" onClick={onClose} aria-label="Stäng">
              <X size={22} />
            </button>
          </span>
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
