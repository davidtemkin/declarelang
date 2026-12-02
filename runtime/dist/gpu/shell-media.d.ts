type Post = (m: {
    t: string;
} & Record<string, unknown>, transfer?: Transferable[]) => void;
export declare function shellMedia(post: Post): (m: Record<string, unknown>) => boolean;
export {};
