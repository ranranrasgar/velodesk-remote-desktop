import { useEffect, useState, type MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

type ResizeDirection = Parameters<
  ReturnType<typeof getCurrentWindow>["startResizeDragging"]
>[0];

interface WindowResizeHandlesProps {
  disabled?: boolean;
}

const EDGE_HANDLES: {
  dir: ResizeDirection;
  className: string;
}[] = [
  {
    dir: "North",
    className: "fixed top-0 left-3.5 right-3.5 z-50 h-1 cursor-ns-resize",
  },
  {
    dir: "South",
    className: "fixed bottom-0 left-3.5 right-3.5 z-50 h-1.5 cursor-ns-resize",
  },
  {
    dir: "West",
    className: "fixed top-3.5 bottom-3.5 left-0 z-50 w-1.5 cursor-ew-resize",
  },
  {
    dir: "East",
    className: "fixed top-3.5 bottom-3.5 right-0 z-50 w-1.5 cursor-ew-resize",
  },
];

const CORNER_HANDLES: {
  dir: ResizeDirection;
  className: string;
  showGrip?: boolean;
}[] = [
  {
    dir: "NorthWest",
    className: "fixed top-0 left-0 z-[51] h-3.5 w-3.5 cursor-nwse-resize",
  },
  {
    dir: "NorthEast",
    className: "fixed top-0 right-0 z-[51] h-3.5 w-3.5 cursor-nesw-resize",
  },
  {
    dir: "SouthWest",
    className: "fixed bottom-0 left-0 z-[51] h-3.5 w-3.5 cursor-nesw-resize",
  },
  {
    dir: "SouthEast",
    className:
      "fixed right-0 bottom-0 z-[51] flex h-4 w-4 cursor-nwse-resize items-end justify-end p-0.5 text-slate-400/70 hover:text-[#163A70]",
    showGrip: true,
  },
];

/**
 * Provides generous 8-directional OS-native resize hit zones along all 4 sides and 4 corners
 * of the VeloDesk window so users can easily resize in every direction (even across thin 1px
 * Windows 10/11 borders or multi-monitor screen seams). Automatically hidden when maximized
 * or in fullscreen mode.
 */
export function WindowResizeHandles({ disabled = false }: WindowResizeHandlesProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let mounted = true;
    const win = getCurrentWindow();

    const syncMaxState = () => {
      win
        .isMaximized()
        .then((max) => {
          if (mounted) setIsMaximized(max);
        })
        .catch(() => {});
    };

    syncMaxState();
    const unlistenPromise = win.onResized(() => {
      syncMaxState();
    });

    return () => {
      mounted = false;
      void unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  if (disabled || isMaximized) {
    return null;
  }

  const startResize = (dir: ResizeDirection) => (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    void getCurrentWindow().startResizeDragging(dir).catch(() => {});
  };

  return (
    <>
      {EDGE_HANDLES.map((h) => (
        <div
          key={h.dir}
          onMouseDown={startResize(h.dir)}
          className={h.className}
        />
      ))}
      {CORNER_HANDLES.map((h) => (
        <div
          key={h.dir}
          onMouseDown={startResize(h.dir)}
          className={h.className}
        >
          {h.showGrip && (
            <svg
              viewBox="0 0 10 10"
              className="pointer-events-none h-2.5 w-2.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <path d="M9 3L3 9M9 6.5L6.5 9" />
            </svg>
          )}
        </div>
      ))}
    </>
  );
}
