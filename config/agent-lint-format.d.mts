export type FormatterMessage = {
  readonly line?: number;
  readonly ruleId: string | null;
  readonly message: string;
};

export type FormatterResult = {
  readonly filePath: string;
  readonly messages: readonly FormatterMessage[];
};

export type FormatterContext = {
  readonly cwd?: string;
  readonly rulesMeta?: Readonly<
    Record<string, { readonly docs?: { readonly url?: string } }>
  >;
};

export default function agentLintFormat(
  results: readonly FormatterResult[],
  context?: FormatterContext,
): string;
