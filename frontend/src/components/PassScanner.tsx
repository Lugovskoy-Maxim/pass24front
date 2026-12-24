'use client';
import { useEffect, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';

export function PassScanner({ onScan }: { onScan: (number: string) => void }) {
  const modal = useRef<HTMLDialogElement>(null),
    video = useRef<HTMLVideoElement>(null);
  const [active, setActive] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (!active) return;
    let cancelled = false,
      stream: MediaStream | undefined,
      timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      cancelled = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    async function start() {
      try {
        const { default: decode } = await import('jsqr');
        if (cancelled) return;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stop();
          return;
        }
        const player = video.current!;
        player.srcObject = stream;
        await player.play();
        const canvas = document.createElement('canvas'),
          ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        function read() {
          if (cancelled) return;
          if (player.videoWidth) {
            canvas.width = Math.min(800, player.videoWidth);
            canvas.height = Math.round(
              (canvas.width * player.videoHeight) / player.videoWidth,
            );
            ctx.drawImage(player, 0, 0, canvas.width, canvas.height);
            const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = decode(frame.data, frame.width, frame.height)?.data;
            if (code) {
              const number = code.match(
                /(?:^|\/ticket\/)(Pass-\d{4}-\d{12})(?:$|[?#])/i,
              )?.[1];
              if (number) {
                stop();
                modal.current?.close();
                onScan(number);
                return;
              }
              setError('Не распознан номер пропуска. Проверьте QR-код.');
            }
          }
          timer = setTimeout(read, 180);
        }
        read();
      } catch {
        if (!cancelled)
          setError(
            'Камера недоступна. Разрешите доступ или введите номер вручную.',
          );
        stop();
      }
    }
    void start();
    return stop;
  }, [active, onScan]);
  return (
    <>
      <button
        type="button"
        className="btn btn-secondary"
        onClick={() => {
          setError('');
          modal.current?.showModal();
          setActive(true);
        }}
      >
        <ScanLine size={18} />
        <span className="hidden sm:inline">Сканировать QR</span>
        <span className="sm:hidden">QR-код</span>
      </button>
      <dialog
        ref={modal}
        aria-label="Сканирование пропуска"
        onClose={() => setActive(false)}
        className="m-auto w-[min(94vw,480px)] p-4 bg-[var(--surface)] text-[var(--foreground)] rounded-xl backdrop:bg-black/60"
      >
        <p>Наведите камеру на QR-код пропуска</p>
        <video
          className="w-full max-h-[60dvh] my-3"
          ref={video}
          playsInline
          muted
        />
        {error && (
          <p role="alert" className="text-sm mb-3">
            {error}
          </p>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => modal.current?.close()}
        >
          Закрыть
        </button>
      </dialog>
    </>
  );
}
