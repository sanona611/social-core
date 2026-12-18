/** Opaque, tenant-namespaced object identifier returned by a StorageAdapter. */
export interface StorageObject {
  readonly key: string;
  readonly contentType: string;
  readonly size: number;
}

export interface StorageWriteInput {
  readonly appId: string;
  readonly key: string;
  readonly contentType: string;
  readonly body: Uint8Array;
}

export interface StorageReadInput {
  readonly appId: string;
  readonly key: string;
}

/** Vendor-neutral private object storage. Keys are opaque and app-scoped. */
export interface StorageAdapter {
  put(input: StorageWriteInput): Promise<StorageObject>;
  get(input: StorageReadInput): Promise<Uint8Array | null>;
  delete(input: StorageReadInput): Promise<void>;
}
