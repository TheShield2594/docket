import { PROVIDER, type Provider } from "@platform/llm/model";

type Notes = Partial<Record<Provider, string>>;
const LABEL: Notes = {
  anthropic: "Anthropic (Claude)",
  openai: "OpenAI (API key)",
  chatgpt: "ChatGPT (subscription)",
  "opencode-go": "OpenCode Go (subscription)",
  google: "Google (Gemini)",
  xai: "xAI (Grok)",
  ollama: "Ollama Cloud (subscription or pay as you go)",
  minimax: "MiniMax (subscription or pay as you go)",
  moonshot: "Moonshot (Kimi)",
  zai: "Z.ai (GLM)",
  compatible: "Your own server, or another with the OpenAI chat API",
};
const NOTE: Notes = {
  chatgpt: "You connect your ChatGPT account on the Assistant page after saving this. OpenAI offers this for open-source apps and ones you run yourself. For a paid or hosted service, it asks you to apply first.",
  openrouter: "OpenRouter passes what's sent on to whoever runs the model you choose.",
  opencode: "Paid for as it's used. OpenCode passes what's sent on to whoever runs the model you choose. Its free models can't be used here.",
  "opencode-go": "Uses the Go subscription the key is from. OpenCode means Go for coding agents and similar traffic, and watches for other use, so check that yours fits. If in doubt, use Zen.",
  ollama: "Runs open models on Ollama's servers. Pro and Max are for one person. If several people will ask questions, Ollama has a Team plan. For Ollama on your own computer, choose “Your own server”.",
  minimax: "Use the key from your M Plan to use that subscription, or a standard key to pay as you go.",
  zai: "Needs a standard API key. Z.ai doesn't allow its GLM Coding Plan to be used here.",
  vercel: "Vercel passes what's sent on to whoever runs the model you choose.",
};

export const labelOf = (p: Provider): string => LABEL[p] ?? PROVIDER[p].name;

/** Choosing a provider, its model and its key. */
export function ProviderFields({ options, value, onChange, saved }: { options: readonly Provider[]; value: Provider; onChange: (p: Provider) => void; saved: { provider: Provider | null; model: string; baseUrl?: string; hasKey: boolean } }) {
  const same = value === saved.provider;
  const info = PROVIDER[value];
  const kept = saved.hasKey && same;
  return (
    <>
      <label>
        Provider
        <select name="provider" value={value} onChange={(e) => onChange(e.target.value as Provider)}>
          {options.map((p) => (
            <option key={p} value={p}>
              {labelOf(p)}
            </option>
          ))}
        </select>
      </label>
      {NOTE[value] && <p className="note">{NOTE[value]}</p>}
      {!info.url && (
        <label>
          Address
          <input name="baseUrl" type="url" defaultValue={saved.baseUrl} required placeholder="http://localhost:11434/v1" autoComplete="off" />
        </label>
      )}
      <label>
        Model
        <input name="model" key={value} defaultValue={same ? saved.model : info.model} required autoComplete="off" spellCheck={false} />
      </label>
      {value === "anthropic" && <p className="note">Claude Opus 5.6 needs an Anthropic account that keeps data for 30 days. If a Claude model declines a question, Anthropic may answer it with another of its models.</p>}
      {info.key !== "personal" && (
        <>
          <label>
            API key
            <input name="key" type="password" autoComplete="off" required={info.key === "required" && !kept} placeholder={kept ? "Saved. Leave empty to keep it." : ""} />
          </label>
          <p className="note">
            {info.keys && (
              <>
                <a href={info.keys} target="_blank" rel="noopener noreferrer">
                  Get a key from {info.name}
                </a>
                .{" "}
              </>
            )}
            Kept encrypted. It&apos;s forgotten if you change the provider{info.url ? "" : " or address"}.{info.key === "optional" && " Leave it empty if your server doesn't use one."}
          </p>
        </>
      )}
    </>
  );
}
