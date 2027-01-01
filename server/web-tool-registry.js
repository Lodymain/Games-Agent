const sessionId = {
  type: "string",
  description: "Opaque in-memory session ID. Keep it secret; sessions are not persisted.",
};

const url = {
  type: "string",
  description: "An HTTP(S) URL the caller is authorized to access. Embedded credentials are rejected.",
};

const compactOptions = {
  maxTokens: {
    type: "integer",
    minimum: 100,
    maximum: 8000,
    description: "Approximate token budget for extracted text (default: 1200); metadata is additional.",
  },
  includeLinks: { type: "boolean", description: "Include a compact, deduplicated link list." },
  includeForms: { type: "boolean", description: "Include form metadata without field values." },
  allowPrivateNetwork: {
    type: "boolean",
    description: "Allow loopback/private addresses for an explicitly authorized local test. Default: false.",
  },
};

const sessionAndUrl = {
  sessionId,
  url,
  ...compactOptions,
};

export const WEB_TOOL_REGISTRY = [
  {
    name: "web.navigate",
    category: "web",
    description: "Fetch an authorized web page and return compact text, links, and form metadata. Creates an in-memory session when sessionId is omitted.",
    inputSchema: {
      type: "object",
      properties: { url, sessionId, ...compactOptions },
      required: ["url"],
    },
  },
  {
    name: "web.extract",
    category: "web",
    description: "Extract a fresh compact view of the current page, or fetch a URL once without keeping a session. Raw HTML is not returned; known submitted values are redacted.",
    inputSchema: {
      type: "object",
      properties: sessionAndUrl,
      anyOf: [{ required: ["sessionId"] }, { required: ["url"] }],
    },
  },
  {
    name: "web.click",
    category: "web",
    description: "Follow a link from the current page by zero-based link index, href, or visible text, then return a compact page.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId,
        linkIndex: { type: "integer", minimum: 0 },
        href: { type: "string" },
        text: { type: "string" },
        ...compactOptions,
      },
      required: ["sessionId"],
      anyOf: [{ required: ["linkIndex"] }, { required: ["href"] }, { required: ["text"] }],
    },
  },
  {
    name: "web.submit",
    category: "web",
    description: "Submit an authorized HTTPS form from the current page with runtime values. Hidden fields are preserved internally; known values are redacted from responses and are not logged by VoiceForge.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId,
        url,
        formIndex: { type: "integer", minimum: 0, description: "Zero-based form index (default: 0)." },
        fields: {
          type: "object",
          additionalProperties: { type: ["string", "number", "boolean"] },
          description: "Values keyed by input name. Prefer environment references for secrets; use web.login for passwords.",
        },
        authorized: { type: "boolean", enum: [true], description: "Confirm the caller is authorized to submit this form." },
        allowCrossOrigin: { type: "boolean", description: "Permit a different form action origin. Default: false." },
        ...compactOptions,
      },
      required: ["authorized"],
      anyOf: [{ required: ["sessionId"] }, { required: ["url"] }],
    },
  },
  {
    name: "web.login",
    category: "web",
    description: "Submit an authorized server-rendered HTTPS login form using a dedicated environment variable. Supports POST forms, hidden CSRF fields, and an optional follow-up URL; does not bypass CAPTCHA or 2FA.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId,
        url,
        formIndex: { type: "integer", minimum: 0 },
        username: { type: "string", description: "Username or email for this login only." },
        email: { type: "string", description: "Alias for username." },
        usernameField: { type: "string", description: "Input name; auto-detects username, email, or login by default." },
        passwordField: { type: "string", description: "Input name; auto-detects password, passwd, or pwd by default." },
        passwordEnv: {
          type: "string",
          description: "Dedicated environment variable name (VOICEFORGE_WEB_PASSWORD or VOICEFORGE_WEB_PASSWORD_SITE). The value is never included in tool input, output, or logs.",
        },
        authorized: { type: "boolean", enum: [true], description: "Confirm the caller owns or is authorized to use this account." },
        followupUrl: { type: "string", description: "Optional protected page to fetch after submitting, for verification." },
        allowCrossOrigin: { type: "boolean", description: "Permit a different form action origin. Default: false." },
        ...compactOptions,
      },
      required: ["authorized", "passwordEnv"],
      allOf: [
        { anyOf: [{ required: ["username"] }, { required: ["email"] }] },
        { anyOf: [{ required: ["sessionId"] }, { required: ["url"] }] },
      ],
    },
  },
  {
    name: "web.close",
    category: "web",
    description: "Discard an in-memory web session and its cookies. This does not log out the remote site.",
    inputSchema: {
      type: "object",
      properties: { sessionId },
      required: ["sessionId"],
    },
  },
];
