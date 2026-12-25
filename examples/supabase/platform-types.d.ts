// Stand-ins for what the Supabase (Deno) runtime provides, so that the example can be type-checked with Node's tools.
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Response | Promise<Response>): void;
};

declare module 'npm:postgres@3.4.5' {
  export default function postgres(url: string, options: { prepare: boolean; max: number }): import('./store.ts').Sql;
}

declare module 'npm:expo-splitwise@0.1.0/server' {
  export * from 'expo-splitwise/server';
}
