export interface LaunchFileLike {
  name: string;
  type: string;
  file: () => Promise<File>;
}

export function registerLaunchQueue(onLaunch: (params: { files: LaunchFileLike[]; targetURL?: string }) => void): void {
  const queue = (window as Window & { launchQueue?: { setConsumer: (consumer: (params: { files?: LaunchFileLike[]; targetURL?: string }) => void) => void } }).launchQueue;
  if (!queue) return;
  queue.setConsumer((params) => {
    onLaunch({ files: params.files ?? [], ...(params.targetURL ? { targetURL: params.targetURL } : {}) });
  });
}
