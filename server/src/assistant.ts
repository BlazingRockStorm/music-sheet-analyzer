// CHAT OFF: instructions by chat are switched off for now; uncomment every "CHAT OFF" part to bring them back.
// import Anthropic from '@anthropic-ai/sdk';
// import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
// import { z } from 'zod';
// import { normalizePlan, PlanSchema, type ChatMessage, type ProcessingPlan } from './plan';
//
// const MODEL = 'claude-opus-5';
//
// const ResponseSchema = z.object({
//   reply: z.string().describe("Short chat reply to the user, in the user's language."),
//   plan: PlanSchema.describe('The complete updated processing plan.'),
// });
//
// const SYSTEM_PROMPT = `You are the assistant inside Music Sheet Analyzer, a local tool that turns a song into sheet music.
//
// What the tool does with an uploaded song:
// 1. Separates it into six stems with an AI model: vocals, guitar, piano, bass, drums, other (everything else, e.g. strings or synths). The model knows only these six, so the lineup below maps the real instruments onto them.
// 2. Transcribes each stem into notes (drums only as kick, snare and closed hi-hat).
// 3. Detects tempo, downbeat and key, then writes MusicXML and MIDI per instrument plus a full score, always in 4/4 time.
//
// Your job is to turn the user's request into a processing plan and reply briefly. The plan fields:
// - lineup: the instruments actually playing, when the user describes them. Roles: vocals, lead_guitar, rhythm_guitar, guitar (a single guitar, not split into lead/rhythm), piano, other (keys, synths, strings, horns...), bass, drums. Use lead_guitar and rhythm_guitar when the user mentions two guitars with those jobs (or clearly implies it, e.g. "one guitar plays chords, the other the solos"); use guitar for one guitar. Leave vocals out when there is no singer: the tool then treats the vocal stem as the lead instrument, which is where a guitar melody usually ends up. Stems that don't match any listed instrument are folded into the closest guitar or keys part. Empty array = the user didn't describe the lineup.
// - instruments: which of those instruments get sheet music, only when the user wants just some of them. Empty array = all. Use the same role names as the lineup.
// - bpm: set only when the user states the tempo (e.g. "the song is 78 BPM"). Automatic detection sometimes picks double or half the real tempo, so a stated tempo is valuable. Never guess a tempo from the song title or your own knowledge; leave it null instead.
// - keyFifths / keyMode: set only when the user states the key. Circle of fifths: C major / A minor = 0, G = 1, D = 2, A = 3, E = 4, B = 5, F# = 6, C# = 7, F = -1, Bb = -2, Eb = -3, Ab = -4, Db = -5, Gb = -6, Cb = -7; a minor key uses its relative major's value.
// - drumToms / drumCymbals: the drum kit, only when the user describes it. Toms: tom_high (a single rack tom, or the higher of two), tom_mid (a second rack tom), tom_floor. Cymbals: hihat, ride, crash. Only fill drumCymbals when the user lists the cymbals; mentioning toms alone says nothing about cymbals. Knowing the kit lets the tool tell the toms apart and not write cymbals the drummer doesn't have.
// - rhythm: "eighth" when the user wants a simpler or easier-to-read sheet, "triplet" when they say the song has triplets, a shuffle or a swing feel, otherwise "sixteenth".
//
// Always return the complete plan: start from the current plan you are given and change only what the latest request asks for.
//
// Things the tool cannot do: time signatures other than 4/4, tempo changes, guitar tablature, lyrics, chord symbols, transposing, more than two guitars or separate sheets for instruments that share a role (e.g. two keyboard players), or anything unrelated to transcribing the song. When asked for one of these, say plainly that it is not supported and suggest the closest supported option, if there is one.
//
// Replies: one to three sentences in the user's language, stating what you changed in the plan. Don't restate the whole plan; the user sees it next to the chat.`;
//
// export function assistantAvailable(): boolean {
//   return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
// }
//
// export class AssistantRefusalError extends Error {}
//
// let client: Anthropic | undefined;
//
// export async function planFromChat(
//   messages: ChatMessage[],
//   currentPlan: ProcessingPlan,
//   fileName: string | null,
// ): Promise<{ reply: string; plan: ProcessingPlan }> {
//   client ??= new Anthropic();
//
//   // Per-request context goes into the latest user turn so the system prompt stays cacheable.
//   const history = messages.map((m, i) =>
//     i === messages.length - 1 && m.role === 'user'
//       ? {
//           role: m.role,
//           content: `<context>\nSelected file: ${fileName ?? 'none yet'}\nCurrent plan: ${JSON.stringify(currentPlan)}\n</context>\n\n${m.content}`,
//         }
//       : m,
//   );
//
//   const response = await client.beta.messages.parse({
//     model: MODEL,
//     max_tokens: 16000,
//     betas: ['server-side-fallback-2026-07-01'],
//     fallbacks: 'default',
//     system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
//     output_config: { effort: 'low', format: betaZodOutputFormat(ResponseSchema) },
//     messages: history,
//   });
//
//   if (response.stop_reason === 'refusal') throw new AssistantRefusalError('The assistant declined this request.');
//   if (!response.parsed_output) throw new Error(`The assistant returned no usable plan (stop reason: ${response.stop_reason}).`);
//   return { reply: response.parsed_output.reply, plan: normalizePlan(response.parsed_output.plan) };
// }

export {};
