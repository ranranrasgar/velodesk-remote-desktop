import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  Camera,
  Copy,
  Crop,
  Download,
  FolderOpen,
  Highlighter,
  ImagePlus,
  Monitor,
  PenTool,
  RotateCcw,
  Scissors,
  Send,
  Square,
  Trash2,
  Type,
  Undo2,
} from "lucide-react";
import type {
  HostIdentity,
  LanPeerInfo,
  OutgoingViewerSession,
} from "../../lib/types";

type SnipToolMode =
  | "crop"
  | "pen"
  | "highlight"
  | "rect"
  | "arrow"
  | "text";

type AnnotationShape =
  | {
      kind: "pen" | "highlight";
      color: string;
      size: number;
      points: { x: number; y: number }[];
    }
  | {
      kind: "rect" | "arrow";
      color: string;
      size: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      kind: "text";
      color: string;
      size: number;
      x: number;
      y: number;
      text: string;
    };

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SnipPageProps {
  identity: HostIdentity;
  lanPeers: LanPeerInfo[];
  outgoingSessions: OutgoingViewerSession[];
  initialImageUrl: string | null;
  defaultTargetPeerId: string | null;
  onConsumeInitialImage: () => void;
  onSendSnipToPeer: (opts: {
    peerId: string;
    peerName: string;
    dataUrl: string;
    fileName: string;
    caption: string;
  }) => Promise<void>;
  onNotify: (
    msg: string,
    kind?: "info" | "success" | "warning" | "error"
  ) => void;
}

const COLORS = ["#DC2626", "#1D4ED8", "#059669", "#D97706", "#0F172A"];

function uint8ToDataUrl(bytes: number[], mime: string): string {
  const u8 = new Uint8Array(bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export function SnipPage({
  identity,
  lanPeers,
  outgoingSessions,
  initialImageUrl,
  defaultTargetPeerId,
  onConsumeInitialImage,
  onSendSnipToPeer,
  onNotify,
}: SnipPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [imageSrc, setImageSrc] = useState<string | null>(initialImageUrl);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({
    w: 1280,
    h: 720,
  });
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [tool, setTool] = useState<SnipToolMode>("pen");
  const [color, setColor] = useState<string>("#DC2626");
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [shapes, setShapes] = useState<AnnotationShape[]>([]);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const [draftCrop, setDraftCrop] = useState<CropRect | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);

  const [textInputPos, setTextInputPos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [textDraft, setTextDraft] = useState("");
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendCaption, setSendCaption] = useState("");
  const [targetPeerId, setTargetPeerId] = useState<string>(
    defaultTargetPeerId ?? ""
  );
  const [busy, setBusy] = useState(false);

  // Sync incoming Snip frame from Remote Desktop tab
  useEffect(() => {
    if (initialImageUrl) {
      setImageSrc(initialImageUrl);
      setCropRect(null);
      setDraftCrop(null);
      setShapes([]);
      onConsumeInitialImage();
    }
  }, [initialImageUrl, onConsumeInitialImage]);

  useEffect(() => {
    if (defaultTargetPeerId) {
      setTargetPeerId(defaultTargetPeerId);
    }
  }, [defaultTargetPeerId]);

  // Recipient dropdown options
  const recipientOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of outgoingSessions) {
      if (s.status === "connected") map.set(s.targetId, s.hostName);
    }
    for (const lp of lanPeers) {
      if (!map.has(lp.device_id)) map.set(lp.device_id, lp.device_name);
    }
    for (const d of identity.devices) {
      if (!map.has(d.id)) map.set(d.id, d.alias);
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [outgoingSessions, lanPeers, identity.devices]);

  useEffect(() => {
    if (!targetPeerId && recipientOptions.length > 0) {
      setTargetPeerId(recipientOptions[0].id);
    }
  }, [targetPeerId, recipientOptions]);

  // Render image + crop overlay + vector annotations onto canvas
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);

    const drawShape = (s: AnnotationShape) => {
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (s.kind === "pen" || s.kind === "highlight") {
        ctx.globalAlpha = s.kind === "highlight" ? 0.36 : 1;
        ctx.lineWidth = s.kind === "highlight" ? s.size * 4 : s.size;
        if (s.points.length > 0) {
          ctx.beginPath();
          ctx.moveTo(s.points[0].x, s.points[0].y);
          for (let i = 1; i < s.points.length; i++) {
            ctx.lineTo(s.points[i].x, s.points[i].y);
          }
          ctx.stroke();
        }
      } else if (s.kind === "rect") {
        ctx.lineWidth = s.size;
        ctx.strokeRect(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1);
      } else if (s.kind === "arrow") {
        ctx.lineWidth = s.size;
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
        ctx.stroke();
        const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
        const head = Math.max(12, s.size * 3.5);
        ctx.beginPath();
        ctx.moveTo(s.x2, s.y2);
        ctx.lineTo(
          s.x2 - head * Math.cos(angle - Math.PI / 6),
          s.y2 - head * Math.sin(angle - Math.PI / 6)
        );
        ctx.lineTo(
          s.x2 - head * Math.cos(angle + Math.PI / 6),
          s.y2 - head * Math.sin(angle + Math.PI / 6)
        );
        ctx.closePath();
        ctx.fill();
      } else if (s.kind === "text") {
        ctx.font = `bold ${Math.max(18, s.size * 5)}px system-ui, sans-serif`;
        ctx.fillText(s.text, s.x, s.y);
      }
      ctx.restore();
    };

    shapes.forEach(drawShape);
    if (draftShape) drawShape(draftShape);

    const activeCrop = draftCrop ?? cropRect;
    if (activeCrop && activeCrop.w > 4 && activeCrop.h > 4) {
      ctx.save();
      ctx.fillStyle = "rgba(15, 23, 42, 0.48)";
      ctx.fillRect(0, 0, canvas.width, activeCrop.y);
      ctx.fillRect(
        0,
        activeCrop.y,
        activeCrop.x,
        activeCrop.h
      );
      ctx.fillRect(
        activeCrop.x + activeCrop.w,
        activeCrop.y,
        canvas.width - (activeCrop.x + activeCrop.w),
        activeCrop.h
      );
      ctx.fillRect(
        0,
        activeCrop.y + activeCrop.h,
        canvas.width,
        canvas.height - (activeCrop.y + activeCrop.h)
      );

      ctx.strokeStyle = "#38BDF8";
      ctx.lineWidth = Math.max(2, Math.round(canvas.width / 500));
      ctx.setLineDash([8, 5]);
      ctx.strokeRect(activeCrop.x, activeCrop.y, activeCrop.w, activeCrop.h);
      ctx.restore();
    }
  }, [shapes, draftShape, draftCrop, cropRect]);

  useEffect(() => {
    if (!imageSrc) {
      imgRef.current = null;
      return;
    }
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
      redraw();
    };
    img.src = imageSrc;
  }, [imageSrc, redraw]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  const toCanvasCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current || !imgRef.current) return;
    const pt = toCanvasCoords(e);

    if (tool === "text") {
      setTextInputPos(pt);
      setTextDraft("");
      return;
    }

    setIsDrawing(true);
    if (tool === "crop") {
      setDraftCrop({ x: pt.x, y: pt.y, w: 0, h: 0 });
    } else if (tool === "pen" || tool === "highlight") {
      setDraftShape({
        kind: tool,
        color,
        size: strokeWidth,
        points: [pt],
      });
    } else if (tool === "rect" || tool === "arrow") {
      setDraftShape({
        kind: tool,
        color,
        size: strokeWidth,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
      });
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const pt = toCanvasCoords(e);
    if (tool === "crop" && draftCrop) {
      const x = Math.min(draftCrop.x, pt.x);
      const y = Math.min(draftCrop.y, pt.y);
      setDraftCrop((prev) =>
        prev
          ? {
              x: pt.x < prev.x ? pt.x : prev.x,
              y: pt.y < prev.y ? pt.y : prev.y,
              w: Math.abs(pt.x - prev.x),
              h: Math.abs(pt.y - prev.y),
            }
          : { x, y, w: 0, h: 0 }
      );
      return;
    }

    setDraftShape((prev) => {
      if (!prev) return null;
      if (prev.kind === "pen" || prev.kind === "highlight") {
        return { ...prev, points: [...prev.points, pt] };
      }
      if (prev.kind === "rect" || prev.kind === "arrow") {
        return { ...prev, x2: pt.x, y2: pt.y };
      }
      return prev;
    });
  };

  const handleMouseUp = () => {
    if (!isDrawing) return;
    setIsDrawing(false);
    if (tool === "crop" && draftCrop) {
      if (draftCrop.w > 12 && draftCrop.h > 12) {
        setCropRect(draftCrop);
      }
      setDraftCrop(null);
      return;
    }
    if (draftShape) {
      setShapes((prev) => [...prev, draftShape]);
      setDraftShape(null);
    }
  };

  // Produce clean cropped + annotated offscreen canvas (without dashed crop guide)
  const buildCompositeCanvas = (): HTMLCanvasElement | null => {
    const img = imgRef.current;
    if (!img) return null;

    const full = document.createElement("canvas");
    full.width = img.naturalWidth;
    full.height = img.naturalHeight;
    const fctx = full.getContext("2d")!;
    fctx.drawImage(img, 0, 0);

    for (const s of shapes) {
      fctx.save();
      fctx.strokeStyle = s.color;
      fctx.fillStyle = s.color;
      fctx.lineCap = "round";
      fctx.lineJoin = "round";
      if (s.kind === "pen" || s.kind === "highlight") {
        fctx.globalAlpha = s.kind === "highlight" ? 0.36 : 1;
        fctx.lineWidth = s.kind === "highlight" ? s.size * 4 : s.size;
        if (s.points.length > 0) {
          fctx.beginPath();
          fctx.moveTo(s.points[0].x, s.points[0].y);
          for (let i = 1; i < s.points.length; i++) {
            fctx.lineTo(s.points[i].x, s.points[i].y);
          }
          fctx.stroke();
        }
      } else if (s.kind === "rect") {
        fctx.lineWidth = s.size;
        fctx.strokeRect(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1);
      } else if (s.kind === "arrow") {
        fctx.lineWidth = s.size;
        fctx.beginPath();
        fctx.moveTo(s.x1, s.y1);
        fctx.lineTo(s.x2, s.y2);
        fctx.stroke();
        const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
        const head = Math.max(12, s.size * 3.5);
        fctx.beginPath();
        fctx.moveTo(s.x2, s.y2);
        fctx.lineTo(
          s.x2 - head * Math.cos(angle - Math.PI / 6),
          s.y2 - head * Math.sin(angle - Math.PI / 6)
        );
        fctx.lineTo(
          s.x2 - head * Math.cos(angle + Math.PI / 6),
          s.y2 - head * Math.sin(angle + Math.PI / 6)
        );
        fctx.closePath();
        fctx.fill();
      } else if (s.kind === "text") {
        fctx.font = `bold ${Math.max(18, s.size * 5)}px system-ui, sans-serif`;
        fctx.fillText(s.text, s.x, s.y);
      }
      fctx.restore();
    }

    if (!cropRect || cropRect.w < 12 || cropRect.h < 12) {
      return full;
    }

    const sx = Math.max(0, Math.round(cropRect.x));
    const sy = Math.max(0, Math.round(cropRect.y));
    const sw = Math.min(full.width - sx, Math.round(cropRect.w));
    const sh = Math.min(full.height - sy, Math.round(cropRect.h));

    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    out.getContext("2d")!.drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
    return out;
  };

  const handleCaptureLocal = async () => {
    setBusy(true);
    try {
      const cap = await invoke<{
        width: number;
        height: number;
        jpeg_bytes: number[];
      }>("capture_local_screen", { monitorIndex: 0 });
      setImageSrc(uint8ToDataUrl(cap.jpeg_bytes, "image/jpeg"));
      setCropRect(null);
      setShapes([]);
      onNotify(`Screenshot layar lokal (${cap.width}×${cap.height}) diambil.`, "success");
    } catch (e) {
      onNotify(`Gagal mengambil layar lokal: ${String(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleOpenImage = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImageSrc(reader.result);
        setCropRect(null);
        setShapes([]);
      }
    };
    reader.readAsDataURL(f);
  };

  const handleCopyClipboard = async () => {
    const out = buildCompositeCanvas();
    if (!out) return;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, out.width, out.height);
    try {
      await invoke("copy_image_rgba_to_clipboard", {
        width: out.width,
        height: out.height,
        rgba: Array.from(imgData.data),
      });
      onNotify("Screenshot disalin ke clipboard Windows/macOS.", "success");
    } catch (e) {
      onNotify(`Gagal menyalin ke clipboard: ${String(e)}`, "error");
    }
  };

  const handleSavePng = async () => {
    const out = buildCompositeCanvas();
    if (!out) return;
    const blob = await new Promise<Blob | null>((res) =>
      out.toBlob(res, "image/png")
    );
    if (!blob) return;
    const buf = new Uint8Array(await blob.arrayBuffer());
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const fileName = `VeloDesk_Snip_${stamp}.png`;
    try {
      const saved = await invoke<{ saved_path: string }>("fs_save_file_to_dir", {
        destDir: null,
        fileName,
        bytes: Array.from(buf),
      });
      onNotify(`Screenshot disimpan: ${saved.saved_path}`, "success");
    } catch (e) {
      onNotify(`Gagal menyimpan screenshot: ${String(e)}`, "error");
    }
  };

  const handleSendToPeer = async (e: React.FormEvent) => {
    e.preventDefault();
    const out = buildCompositeCanvas();
    if (!out || !targetPeerId) return;
    const dataUrl = out.toDataURL("image/png");
    const rec = recipientOptions.find((r) => r.id === targetPeerId);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    setBusy(true);
    try {
      await onSendSnipToPeer({
        peerId: targetPeerId,
        peerName: rec?.name || targetPeerId,
        dataUrl,
        fileName: `Snip_${stamp}.png`,
        caption: sendCaption.trim(),
      });
      setSendModalOpen(false);
      setSendCaption("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-[calc(100vh-124px)] flex-col gap-3">
      {/* Top Capture Source Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-5 py-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => void handleCaptureLocal()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f] disabled:opacity-50"
          >
            <Camera className="h-4 w-4" />
            Ambil Layar Lokal
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleOpenImage}
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ImagePlus className="h-4 w-4" />
            Buka Gambar
          </button>

          {imageSrc && (
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-mono text-[11px] text-slate-600">
              {imgSize.w}×{imgSize.h}px
              {cropRect
                ? ` · Crop: ${Math.round(cropRect.w)}×${Math.round(cropRect.h)}`
                : ""}
            </span>
          )}
        </div>

        {/* Annotation Tools */}
        {imageSrc && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "crop", label: "Potong", icon: Crop },
                { id: "pen", label: "Pena", icon: PenTool },
                { id: "highlight", label: "Stabilo", icon: Highlighter },
                { id: "rect", label: "Kotak", icon: Square },
                { id: "arrow", label: "Panah", icon: ArrowUpRight },
                { id: "text", label: "Teks", icon: Type },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tool === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTool(item.id)}
                  className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? "bg-[#163A70] text-white"
                      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{item.label}</span>
                </button>
              );
            })}

            <div className="mx-1 flex items-center gap-1">
              {COLORS.map((c) => (
                <button
                  key={c}
                  onClick={() => setColor(c)}
                  className={`h-5 w-5 rounded-full border-2 ${
                    color === c ? "border-slate-900 scale-110" : "border-white"
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>

            <select
              value={strokeWidth}
              onChange={(e) => setStrokeWidth(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs"
            >
              <option value={2}>Tipis</option>
              <option value={4}>Sedang</option>
              <option value={7}>Tebal</option>
            </select>

            <button
              onClick={() => setShapes((prev) => prev.slice(0, -1))}
              disabled={shapes.length === 0}
              className="rounded-xl border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              title="Undo Anotasi"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              onClick={() => {
                setShapes([]);
                setCropRect(null);
              }}
              className="rounded-xl border border-slate-200 p-1.5 text-rose-600 hover:bg-rose-50"
              title="Reset Potong & Anotasi"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* Main Editor Canvas */}
      <div className="relative flex flex-1 items-center justify-center overflow-auto rounded-2xl border border-slate-200 bg-slate-900/95 p-4 shadow-inner">
        {!imageSrc ? (
          <div className="max-w-md rounded-2xl border border-white/10 bg-slate-800/80 p-8 text-center text-slate-200">
            <Scissors className="mx-auto h-10 w-10 text-blue-400" />
            <h3 className="mt-3 text-base font-bold">
              Siap Mengambil Screenshot
            </h3>
            <p className="mt-1.5 text-xs text-slate-400">
              Klik <b>Ambil Layar Lokal</b> di atas, buka gambar dari disk, atau
              klik tombol <b>Snip</b> saat mengendalikan desktop remote untuk
              mengedit, memotong, menandai, lalu mengirim ke rekan tim.
            </p>
            <button
              onClick={() => void handleCaptureLocal()}
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-600"
            >
              <Monitor className="h-4 w-4" /> Ambil Layar Sekarang
            </button>
          </div>
        ) : (
          <div className="relative inline-block">
            <canvas
              ref={canvasRef}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              className="max-h-[calc(100vh-280px)] max-w-full cursor-crosshair rounded-lg bg-black shadow-2xl"
            />
          </div>
        )}

        {/* Inline Floating Text Input */}
        {textInputPos && (
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (textDraft.trim()) {
                  setShapes((prev) => [
                    ...prev,
                    {
                      kind: "text",
                      color,
                      size: strokeWidth,
                      x: textInputPos.x,
                      y: textInputPos.y,
                      text: textDraft.trim(),
                    },
                  ]);
                }
                setTextInputPos(null);
              }}
              className="w-80 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl"
            >
              <div className="text-xs font-bold text-[#0F274A]">
                Tambahkan Label Teks
              </div>
              <input
                autoFocus
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                placeholder="Ketik teks anotasi..."
                className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setTextInputPos(null)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-[#163A70] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  Tempel Teks
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* Bottom Action Footer: Salin | Simpan | Kirim */}
      {imageSrc && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-5 py-3 shadow-xs">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            {cropRect ? (
              <button
                onClick={() => setCropRect(null)}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset Potongan
              </button>
            ) : (
              <span>
                Tip: Pilih alat <b>Potong</b> lalu seret kotak di atas gambar
                untuk memotong area tertentu.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => void handleCopyClipboard()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Copy className="h-4 w-4" /> Salin
            </button>
            <button
              onClick={() => void handleSavePng()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" /> Simpan
            </button>
            <button
              onClick={() =>
                recipientOptions.length > 0
                  ? setSendModalOpen(true)
                  : onNotify(
                      "Belum ada perangkat LAN atau kontak tersedia untuk dikirimi gambar.",
                      "warning"
                    )
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-5 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
            >
              <Send className="h-4 w-4" /> Kirim
            </button>
          </div>
        </div>
      )}

      {/* Send Snip to Peer Modal */}
      {sendModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleSendToPeer}
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
          >
            <div className="flex items-center gap-2 text-sm font-bold text-[#0F274A]">
              <FolderOpen className="h-4 w-4 text-[#1D4ED8]" />
              Kirim Screenshot ke Perangkat
            </div>
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Perangkat Tujuan
                </label>
                <select
                  value={targetPeerId}
                  onChange={(e) => setTargetPeerId(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2"
                >
                  {recipientOptions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Keterangan Tambahan (Opsional)
                </label>
                <input
                  value={sendCaption}
                  onChange={(e) => setSendCaption(e.target.value)}
                  placeholder="Contoh: Mohon dicek error di bagian ini..."
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSendModalOpen(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={busy || !targetPeerId}
                className="rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f] disabled:opacity-50"
              >
                {busy ? "Mengirim..." : "Kirim Sekarang"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
