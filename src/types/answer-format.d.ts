/*
 * Types of the local answer formatter (shared/answerFormat.ts, window.CodePadAnswerFormat). Nothing here is a module.
 */

interface CodePadAnswerFormatApi {
  formatAnswer(text: string, prompt?: string): string;
  needsFormat(text: string): boolean;
}

declare var CodePadAnswerFormat: CodePadAnswerFormatApi;
