
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  MessageSquare,
  FileText,
  Users,
  LogOut,
  Menu,
  Bot,
  Plus,
  Send,
  Loader2,
  Wrench,
  Package,
  ClipboardList,
  History,
} from "lucide-react";
import {
  ApiError,
  CONNECTION_ERROR_MESSAGE,
  formatApiErrorDetail,
  loginErrorMessage,
} from "./api/errors";
import AuditLogPage from "./admin/AuditLogPage";
import WorkshopPage from "./warehouse/WarehousePage";
import MyJobsPage from "./field/MyJobsPage";
import OfficePage from "./office/OfficePage";
import "./shared/jobs.css";
import {
  assignableRoles,
  canChangeRole,
  canManageDocuments,
  canManageUsers as roleManagesUsers,
  canUseAiAssistant,
  jobsPageLabel,
  roleLabel,
  startPageForRole,
  TENANT_MANAGED_ROLES,
  WORKSHOP_ROLES,
  worksInTheField,
  type UserRole,
} from "./shared/roles";
import { API_URL, SessionExpiredError, createSession } from "./api/session";
import { fileNameFrom, isFileType } from "./shared/download";
import "./App.css";

type Page = "jobs" | "chat" | "documents" | "workshop" | "users" | "audit" | "settings";

type Message = {
  id: string;
  role: string;
  content: string;
  created_at: string;
};

type Conversation = {
  id: string;
  title: string;
  created_at: string;
  messages: Message[];
};

type KnowledgeDocument = {
  id: string;
  filename: string;
  status: "uploaded" | "processing" | "processed" | "failed";
  created_at: string;
};

type AppUser = {
  id: string;
  email: string;
  role: UserRole;
  tenant_id: string | null;
  is_active: boolean;
};

// Same breakpoint as the narrow-screen rules in App.css. On such screens the
// sidebar starts closed and covers the content while it is open.
const NARROW_SCREEN = "(max-width: 700px)";

function isNarrowScreen(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(NARROW_SCREEN).matches;
}

// One session for the whole app: the access token and its renewal.
const session = createSession({ apiUrl: API_URL });

// JSON in and out. A FormData body is sent as multipart (the browser
// sets the boundary), and a file response (an image, a PDF, a CSV or
// Excel report) is returned as a File named by its Content-Disposition.
// Defined outside App so that its identity never changes: pages can load
// their data in an effect that depends on it.
async function apiRequest(path: string, options: RequestInit = {}) {
  let response: Response;
  const form = options.body instanceof FormData;
  try {
    response = await session.fetch(path, {
      ...options,
      headers: form
        ? options.headers
        : { "Content-Type": "application/json", ...options.headers },
    });
  } catch (err) {
    if (err instanceof SessionExpiredError) throw err;
    throw new Error(CONNECTION_ERROR_MESSAGE);
  }

  if (response.ok && isFileType(response.headers.get("Content-Type"))) {
    const blob = await response.blob();
    return new File([blob], fileNameFrom(response.headers.get("Content-Disposition")), { type: blob.type });
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new ApiError(
      formatApiErrorDetail(data.detail) || "Något gick fel.",
      response.status,
      data.detail
    );
  }

  return data;
}

function App() {
  const [token, setToken] = useState<string | null>(session.token());

  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [documentLoading, setDocumentLoading] = useState(false);
  const [documentError, setDocumentError] = useState("");
  const [uploading, setUploading] = useState(false);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const [page, setPage] = useState<Page>("chat");
  // Tapping the page you are on starts it over, e.g. back from a job to
  // the list: the page is mounted again with a new key.
  const [pageVisit, setPageVisit] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrowScreen());

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversation, setActiveConversation] =
    useState<Conversation | null>(null);

  const [messageInput, setMessageInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState("");

  const [currentUser, setCurrentUser] = useState<AppUser | null>(null);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState("");
  const [creatingUser, setCreatingUser] = useState(false);
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState<UserRole>("technician");
  const [newUserTenantId, setNewUserTenantId] = useState("");
  const [roleDrafts, setRoleDrafts] = useState<Record<string, UserRole>>({});
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);


  // Signed out elsewhere (refresh refused): back to the login form.
  useEffect(() => session.onEnded(() => clearSignedInState()), []);

  // A reload or a new tab without an access token: the refresh cookie may
  // still hold a session.
  useEffect(() => {
    if (!session.token()) {
      void session.refresh().then((renewed) => {
        if (renewed) setToken(renewed);
      });
    }
  }, []);

  async function loadDocuments() {
    setDocumentLoading(true);
    setDocumentError("");

    try {
      const data: KnowledgeDocument[] = await apiRequest(
        "/knowledge/documents"
      );
      setDocuments(data);
    } catch (err) {
      setDocumentError(
        err instanceof Error ? err.message : "Kunde inte hämta dokument."
      );
    } finally {
      setDocumentLoading(false);
    }
  }

  async function uploadDocument(file: File) {
    setUploading(true);
    setDocumentError("");

    try {
      const formData = new FormData();
      formData.append("file", file);

      // No Content-Type: the browser sets the multipart boundary.
      const response = await session.fetch("/knowledge/documents", {
        method: "POST",
        body: formData,
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(formatApiErrorDetail(data.detail) || "Uppladdningen misslyckades.");
      }

      await loadDocuments();
    } catch (err) {
      setDocumentError(
        err instanceof Error ? err.message : "Kunde inte ladda upp dokumentet."
      );
    } finally {
      setUploading(false);
    }
  }

  async function reindexDocument(documentId: string) {
    setDocumentError("");

    try {
      await apiRequest(
        `/knowledge/documents/${documentId}/reindex`,
        { method: "POST" }
      );

      await loadDocuments();
    } catch (err) {
      setDocumentError(
        err instanceof Error ? err.message : "Omindexeringen misslyckades."
      );
    }
  }

  async function loadUsers() {
    setUsersLoading(true);
    setUsersError("");

    try {
      const data: AppUser[] = await apiRequest("/users");
      setUsers(data);
      setRoleDrafts(
        Object.fromEntries(data.map((user) => [user.id, user.role]))
      );
    } catch (err) {
      setUsersError(
        err instanceof Error ? err.message : "Kunde inte hämta användarna."
      );
    } finally {
      setUsersLoading(false);
    }
  }

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentUser) return;

    setCreatingUser(true);
    setUsersError("");

    const payload: {
      email: string;
      password: string;
      role: UserRole;
      tenant_id?: string | null;
    } = {
      email: newUserEmail.trim(),
      password: newUserPassword,
      role: newUserRole,
    };

    if (currentUser.role === "platform_admin") {
      payload.tenant_id =
        newUserRole === "platform_admin" ? null : newUserTenantId.trim();
    }

    try {
      await apiRequest("/users", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      setNewUserEmail("");
      setNewUserPassword("");
      setNewUserRole(
        currentUser.role === "customer_admin" ? "technician" : "customer_admin"
      );
      setNewUserTenantId("");
      await loadUsers();
    } catch (err) {
      setUsersError(
        err instanceof Error ? err.message : "Kunde inte skapa användaren."
      );
    } finally {
      setCreatingUser(false);
    }
  }

  async function updateUserRole(user: AppUser) {
    const role = roleDrafts[user.id];
    if (!role || role === user.role) return;

    setUpdatingUserId(user.id);
    setUsersError("");

    try {
      const updated: AppUser = await apiRequest(
        `/users/${user.id}/role`,
        {
          method: "PATCH",
          body: JSON.stringify({ role }),
        }
      );

      setUsers((previous) =>
        previous.map((item) => (item.id === updated.id ? updated : item))
      );
      setRoleDrafts((previous) => ({
        ...previous,
        [updated.id]: updated.role,
      }));
    } catch (err) {
      setUsersError(
        err instanceof Error ? err.message : "Kunde inte ändra användarrollen."
      );
      setRoleDrafts((previous) => ({
        ...previous,
        [user.id]: user.role,
      }));
    } finally {
      setUpdatingUserId(null);
    }
  }

  async function toggleUserStatus(user: AppUser) {
    setUpdatingUserId(user.id);
    setUsersError("");

    try {
      const updated: AppUser = await apiRequest(
        `/users/${user.id}/status`,
        {
          method: "PATCH",
          body: JSON.stringify({ is_active: !user.is_active }),
        }
      );

      setUsers((previous) =>
        previous.map((item) => (item.id === updated.id ? updated : item))
      );
    } catch (err) {
      setUsersError(
        err instanceof Error ? err.message : "Kunde inte ändra kontostatus."
      );
    } finally {
      setUpdatingUserId(null);
    }
  }

  // Who is signed in. Runs once per sign-in (and page load with a stored
  // session), so the start page never overrides navigation within a
  // session. Signing out clears the user in clearSignedInState.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (apiRequest("/auth/me") as Promise<AppUser>).then(
      (data) => {
        if (cancelled) return;
        setCurrentUser(data);
        setPage(startPageForRole(data.role));
      },
      (err) => {
        if (cancelled) return;
        setUsersError(
          err instanceof Error ? err.message : "Kunde inte hämta användarprofilen."
        );
      }
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  // The documents and the users are loaded when their page is opened.
  function openPage(next: Page) {
    if (next === page) setPageVisit((visit) => visit + 1);
    setPage(next);
    if (next === "documents") void loadDocuments();
    if (next === "users") void loadUsers();
  }


  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);

    try {
      let response: Response;
      try {
        response = await session.login(email, password);
      } catch {
        // fetch only throws when the server cannot be reached.
        throw new Error(CONNECTION_ERROR_MESSAGE);
      }

      // A proxy error page is not JSON; fall back to the generic message.
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(loginErrorMessage(response.status, data.detail));
      }

      setToken(data.access_token);
      setPassword("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : CONNECTION_ERROR_MESSAGE
      );
    } finally {
      setLoading(false);
    }
  }

  function handleLogout() {
    // Ends the session on the server too; the local state goes regardless.
    void session.logout().catch(() => undefined);
    clearSignedInState();
  }

  function clearSignedInState() {
    setToken(null);
    setPassword("");
    setConversations([]);
    setActiveConversation(null);
    setMessageInput("");
    setCurrentUser(null);
    setUsers([]);
    // The next user may not have access to the current page (e.g. a
    // platform admin after a workshop user), so always start from chat.
    setPage("chat");
  }

  // Viewers may not use the AI assistant; loading would only answer 403.
  const usesAiAssistant = currentUser !== null && canUseAiAssistant(currentUser.role);
  useEffect(() => {
    if (!token || !usesAiAssistant) return;
    let cancelled = false;
    (apiRequest("/conversations") as Promise<Conversation[]>).then(
      (data) => {
        if (cancelled) return;
        setConversations(data);
        setActiveConversation(data[0] ?? null);
      },
      (err) => {
        if (cancelled) return;
        setChatError(
          err instanceof Error ? err.message : "Kunde inte hämta konversationer."
        );
      }
    );
    return () => {
      cancelled = true;
    };
  }, [token, usesAiAssistant]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeConversation?.messages]);

  async function createConversation(title: string) {
    const conversation: Conversation = await apiRequest("/conversations", {
      method: "POST",
      body: JSON.stringify({ title }),
    });

    setConversations((previous) => [conversation, ...previous]);
    setActiveConversation(conversation);

    return conversation;
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const content = messageInput.trim();

    if (!content || sending) return;

    setSending(true);
    setChatError("");
    setMessageInput("");

    try {
      let conversation = activeConversation;

      if (!conversation) {
        const title =
          content.length > 45 ? `${content.slice(0, 45)}...` : content;

        conversation = await createConversation(title);
      }

      const updated: Conversation = await apiRequest(
        `/conversations/${conversation.id}/messages`,
        {
          method: "POST",
          body: JSON.stringify({ content }),
        }
      );

      setActiveConversation(updated);

      setConversations((previous) =>
        previous.map((item) =>
          item.id === updated.id ? updated : item
        )
      );
    } catch (err) {
      setMessageInput(content);
      setChatError(
        err instanceof Error ? err.message : "Kunde inte skicka meddelandet."
      );
    } finally {
      setSending(false);
    }
  }

  function startNewConversation() {
    setActiveConversation(null);
    setMessageInput("");
    setChatError("");
  }

  const canManageUsers = roleManagesUsers(currentUser?.role);

  const canAccessWorkshop =
    currentUser !== null && WORKSHOP_ROLES.includes(currentUser.role);

  // Only pages the role may use: the others would answer 403.
  const navigation = [
    ...(canAccessWorkshop
      ? [{ id: "jobs" as Page, label: jobsPageLabel(currentUser.role), icon: ClipboardList }]
      : []),
    ...(canAccessWorkshop
      ? [{ id: "workshop" as Page, label: "Lager", icon: Package }]
      : []),
    ...(currentUser !== null && canUseAiAssistant(currentUser.role)
      ? [{ id: "chat" as Page, label: "AI-assistent", icon: MessageSquare }]
      : []),
    ...(currentUser !== null && canManageDocuments(currentUser.role)
      ? [{ id: "documents" as Page, label: "Dokumentation", icon: FileText }]
      : []),
    ...(canManageUsers
      ? [{ id: "users" as Page, label: "Användare", icon: Users }]
      : []),
    ...(canManageUsers
      ? [{ id: "audit" as Page, label: "Ändringslogg", icon: History }]
      : []),
    // "Inställningar" is hidden until the settings page has functionality.
  ];

  if (!token) {
    return (
      <div className="login-page">
        <form className="login-card" onSubmit={handleLogin}>
          <Wrench size={42} />
          <h1>Fältkoll</h1>
          <p>Logga in för att se dina jobb</p>

          <label htmlFor="email">E-postadress</label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="namn@foretag.se"
            required
          />

          <label htmlFor="password">Lösenord</label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Ditt lösenord"
            required
          />

          {error && <div className="login-error">{error}</div>}

          <button type="submit" disabled={loading}>
            {loading ? "Loggar in..." : "Logga in"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className={`sidebar ${sidebarOpen ? "" : "closed"}`}>
        <div className="brand">
          <Wrench size={28} />
          <span>Fältkoll</span>
        </div>

        <div className="nav-label">ARBETSYTA</div>

        <nav>
          {navigation.map((item) => {
            const Icon = item.icon;

            return (
              <button
                key={item.id}
                className={`nav-item ${page === item.id ? "active" : ""}`}
                onClick={() => {
                  openPage(item.id);
                  if (isNarrowScreen()) setSidebarOpen(false);
                }}
              >
                <Icon size={19} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-bottom">
          <button className="nav-item" onClick={handleLogout}>
            <LogOut size={19} />
            <span>Logga ut</span>
          </button>
        </div>
      </aside>

      {sidebarOpen && (
        // Only displayed on narrow screens (App.css), where the open sidebar
        // covers the content: a click outside it closes it.
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Stäng menyn"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <main className="main">
        <header className="topbar">
          <button
            className="menu-button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label={sidebarOpen ? "Dölj menyn" : "Visa menyn"}
            aria-expanded={sidebarOpen}
          >
            <Menu size={22} />
          </button>

          <span className="topbar-title">
            {navigation.find((item) => item.id === page)?.label ?? "Fältkoll"}
          </span>
          <span className="user-label">
            <span className="user-email">
              {currentUser?.email || email || "Inloggad användare"}
            </span>
            {currentUser && (
              <span className="user-role-badge">{roleLabel(currentUser.role)}</span>
            )}
          </span>
        </header>

        <section className="content">
          {page === "chat" && (
            <div className="chat-layout">
              <aside className="chat-history">
                <button
                  className="new-chat-button"
                  onClick={startNewConversation}
                >
                  <Plus size={18} />
                  Ny konversation
                </button>

                <h3>TIDIGARE KONVERSATIONER</h3>

                {conversations.map((conversation) => (
                  <button
                    key={conversation.id}
                    className={`conversation-item ${
                      activeConversation?.id === conversation.id ? "selected" : ""
                    }`}
                    onClick={() => {
                      setActiveConversation(conversation);
                      setChatError("");
                    }}
                  >
                    <MessageSquare size={16} />
                    <span>{conversation.title}</span>
                  </button>
                ))}
              </aside>

              <div className="chat-main">
                <div className="chat-heading">
                  <div>
                    <h1>AI-assistent</h1>
                    <p>
                      Ställ tekniska frågor och få svar baserade på er
                      dokumentation.
                    </p>
                  </div>
                </div>

                <div className="messages-area">
                  {!activeConversation && (
                    <div className="chat-welcome">
                      <Bot size={48} />
                      <h2>Vad kan jag hjälpa dig med?</h2>
                      <p>
                        Ställ en fråga om era maskiner, manualer eller tekniska
                        dokument.
                      </p>
                    </div>
                  )}

                  {activeConversation?.messages.map((message) => (
                    <div
                      key={message.id}
                      className={`message-row ${message.role}`}
                    >
                      <div className="message-avatar">
                        {message.role === "assistant" ? (
                          <Bot size={19} />
                        ) : (
                          <Users size={19} />
                        )}
                      </div>

                      <div className="message-bubble">
                        <div className="message-role">
                          {message.role === "assistant" ? "AI-assistent" : "Du"}
                        </div>
                        <div className="message-content">
                          {message.content}
                        </div>
                      </div>
                    </div>
                  ))}

                  {sending && (
                    <div className="message-row assistant">
                      <div className="message-avatar">
                        <Bot size={19} />
                      </div>
                      <div className="message-bubble">
                        <div className="message-role">AI-assistent</div>
                        <div className="loading-message">
                          <Loader2 size={17} className="spinner" />
                          Tänker...
                        </div>
                      </div>
                    </div>
                  )}

                  <div ref={messagesEndRef} />
                </div>

                {chatError && (
                  <div className="chat-error">{chatError}</div>
                )}

                <form className="chat-input-area" onSubmit={sendMessage}>
                  <textarea
                    value={messageInput}
                    onChange={(event) => setMessageInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                      }
                    }}
                    placeholder="Skriv din fråga här..."
                    rows={2}
                    disabled={sending}
                  />

                  <button
                    type="submit"
                    disabled={sending || !messageInput.trim()}
                    aria-label="Skicka meddelande"
                  >
                    <Send size={19} />
                  </button>
                </form>
                <div className="chat-disclaimer">
                  AI-svar kan innehålla fel. Kontrollera alltid viktig teknisk
                  information.
                </div>
              </div>
            </div>
          )}


{page === "documents" && (
  <div className="documents-page">
    <div className="documents-heading">
      <div>
        <h1>Dokumentation</h1>
        <p>Hantera kundens tekniska dokument och manualer.</p>
      </div>

      <button
        className="refresh-documents"
        onClick={loadDocuments}
        disabled={documentLoading}
      >
        Uppdatera
      </button>
    </div>

    <div className="upload-card">
      <FileText size={32} />
      <h2>Ladda upp dokument</h2>
      <p>Välj en PDF-fil. Maximal filstorlek är 20 MB.</p>

      <label className="upload-button">
        {uploading ? "Laddar upp..." : "Välj PDF-fil"}
        <input
          type="file"
          accept=".pdf,application/pdf"
          disabled={uploading}
          onChange={(event) => {
            const file = event.target.files?.[0];

            if (file) {
              void uploadDocument(file);
              event.target.value = "";
            }
          }}
        />
      </label>
    </div>

    {documentError && (
      <div className="document-error">{documentError}</div>
    )}

    <div className="documents-list">
      <h2>Uppladdade dokument</h2>

      {documentLoading ? (
        <p>Hämtar dokument...</p>
      ) : documents.length === 0 ? (
        <p>Inga dokument har laddats upp ännu.</p>
      ) : (
        documents.map((document) => (
          <div className="document-item" key={document.id}>
            <div className="document-info">
              <FileText size={22} />
              <div>
                <strong>{document.filename}</strong>
                <span>
                  {new Date(document.created_at).toLocaleDateString("sv-SE")}
                </span>
              </div>
            </div>

            <div className="document-actions">
              <span className={`document-status ${document.status}`}>
                {document.status === "processed"
                  ? "Bearbetad"
                  : document.status === "processing"
                    ? "Bearbetas"
                    : document.status === "failed"
                      ? "Misslyckades"
                      : "Uppladdad"}
              </span>

              <button
                onClick={() => void reindexDocument(document.id)}
                disabled={
                  document.status === "processing" || uploading
                }
              >
                Indexera om
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  </div>
)}


          {page === "users" && canManageUsers && (
            <div className="users-page">
              <div className="users-heading">
                <div>
                  <h1>Användare</h1>
                  <p>Hantera användare och behörigheter i kundmiljön.</p>
                </div>
                <button
                  className="refresh-documents"
                  onClick={() => void loadUsers()}
                  disabled={usersLoading}
                >
                  {usersLoading ? "Hämtar..." : "Uppdatera"}
                </button>
              </div>

              {!canManageUsers ? (
                <div className="document-error">
                  Du saknar behörighet att administrera användare.
                </div>
              ) : (
                <>
                  {usersError && (
                    <div className="document-error">{usersError}</div>
                  )}

                  <form className="user-create-card" onSubmit={createUser}>
                    <div className="user-section-heading">
                      <Users size={22} />
                      <div>
                        <h2>Skapa användare</h2>
                        <p>
                          {currentUser?.role === "customer_admin"
                            ? "Du kan skapa användare för kontor, lager, tekniker och läsare i ditt företag."
                            : "Skapa en användare och ange kundmiljö där det behövs."}
                        </p>
                      </div>
                    </div>

                    <div className="user-form-grid">
                      <label>
                        E-postadress
                        <input
                          type="email"
                          value={newUserEmail}
                          onChange={(event) => setNewUserEmail(event.target.value)}
                          placeholder="namn@foretag.se"
                          required
                        />
                      </label>

                      <label>
                        Tillfälligt lösenord
                        <input
                          type="password"
                          value={newUserPassword}
                          onChange={(event) =>
                            setNewUserPassword(event.target.value)
                          }
                          placeholder="Minst 12 tecken"
                          minLength={12}
                          required
                        />
                      </label>

                      <label>
                        Roll
                        <select
                          value={newUserRole}
                          onChange={(event) =>
                            setNewUserRole(event.target.value as UserRole)
                          }
                        >
                          {(currentUser?.role === "customer_admin"
                            ? TENANT_MANAGED_ROLES
                            : (["platform_admin", "customer_admin", ...TENANT_MANAGED_ROLES] as UserRole[])
                          ).map((role) => (
                            <option key={role} value={role}>
                              {roleLabel(role)}
                            </option>
                          ))}
                        </select>
                      </label>

                      {currentUser?.role === "platform_admin" &&
                        newUserRole !== "platform_admin" && (
                          <label>
                            Kundmiljöns ID
                            <input
                              type="text"
                              value={newUserTenantId}
                              onChange={(event) =>
                                setNewUserTenantId(event.target.value)
                              }
                              placeholder="UUID för kundmiljön"
                              required
                            />
                          </label>
                        )}
                    </div>

                    <button
                      className="user-primary-button"
                      type="submit"
                      disabled={creatingUser}
                    >
                      {creatingUser ? "Skapar användare..." : "Skapa användare"}
                    </button>
                    <p className="user-form-hint">
                      Lösenordet måste innehålla minst 12 tecken.
                    </p>
                  </form>

                  <div className="users-list-section">
                    <h2>Registrerade användare</h2>

                    {usersLoading ? (
                      <p>Hämtar användare...</p>
                    ) : users.length === 0 ? (
                      <p>Inga användare hittades.</p>
                    ) : (
                      <div className="users-table-wrap">
                        <table className="users-table">
                          <thead>
                            <tr>
                              <th>E-post</th>
                              <th>Roll</th>
                              <th>Status</th>
                              <th>Åtgärder</th>
                            </tr>
                          </thead>
                          <tbody>
                            {users.map((listedUser) => {
                              const isSelf =
                                listedUser.id === currentUser?.id;
                              const availableRoles = assignableRoles(
                                currentUser?.role,
                                listedUser.tenant_id
                              );
                              const roleEditable = canChangeRole(
                                currentUser?.role,
                                listedUser.role,
                                listedUser.tenant_id
                              );

                              return (
                                <tr key={listedUser.id}>
                                  <td>
                                    <strong>{listedUser.email}</strong>
                                    {isSelf && (
                                      <span className="you-label">Du</span>
                                    )}
                                  </td>
                                  <td>
                                    {roleEditable ? (
                                      <select
                                        className="user-role-select"
                                        value={
                                          roleDrafts[listedUser.id] ??
                                          listedUser.role
                                        }
                                        disabled={
                                          isSelf ||
                                          updatingUserId === listedUser.id
                                        }
                                        onChange={(event) =>
                                          setRoleDrafts((previous) => ({
                                            ...previous,
                                            [listedUser.id]: event.target
                                              .value as UserRole,
                                          }))
                                        }
                                      >
                                        {availableRoles.map((role) => (
                                          <option key={role} value={role}>
                                            {roleLabel(role)}
                                          </option>
                                        ))}
                                      </select>
                                    ) : (
                                      <span className="user-role-text">
                                        {roleLabel(listedUser.role)}
                                      </span>
                                    )}
                                  </td>
                                  <td>
                                    <span
                                      className={`user-status ${
                                        listedUser.is_active
                                          ? "active"
                                          : "inactive"
                                      }`}
                                    >
                                      {listedUser.is_active
                                        ? "Aktiv"
                                        : "Inaktiv"}
                                    </span>
                                  </td>
                                  <td>
                                    <div className="user-row-actions">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void updateUserRole(listedUser)
                                        }
                                        disabled={
                                          isSelf ||
                                          !roleEditable ||
                                          updatingUserId === listedUser.id ||
                                          (roleDrafts[listedUser.id] ??
                                            listedUser.role) ===
                                            listedUser.role
                                        }
                                      >
                                        Spara roll
                                      </button>
                                      <button
                                        type="button"
                                        className={
                                          listedUser.is_active
                                            ? "user-disable-button"
                                            : "user-enable-button"
                                        }
                                        onClick={() =>
                                          void toggleUserStatus(listedUser)
                                        }
                                        disabled={
                                          isSelf ||
                                          updatingUserId === listedUser.id ||
                                          (currentUser?.role === "customer_admin" &&
                                            !TENANT_MANAGED_ROLES.includes(listedUser.role))
                                        }
                                      >
                                        {listedUser.is_active
                                          ? "Inaktivera"
                                          : "Aktivera"}
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Workshop data is tenant data: platform admins get neither the
              menu item nor the page. */}
          {page === "workshop" && canAccessWorkshop && currentUser && (
            <WorkshopPage key={pageVisit} apiRequest={apiRequest} currentUser={currentUser} />
          )}

          {page === "jobs" && canAccessWorkshop && currentUser &&
            (worksInTheField(currentUser.role) ? (
              <MyJobsPage key={pageVisit} apiRequest={apiRequest} currentUser={currentUser} />
            ) : (
              <OfficePage key={pageVisit} apiRequest={apiRequest} currentUser={currentUser} />
            ))}

          {page === "audit" && canManageUsers && <AuditLogPage apiRequest={apiRequest} />}

          {page === "settings" && (
            <>
              <h1>Inställningar</h1>
              <p>Konfigurera plattformen.</p>
            </>
          )}
        </section>
      </main>

      {/* Phones: the pages as tabs at the bottom, within thumb's reach. */}
      <nav className="bottom-nav" aria-label="Sidor">
        {navigation.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={page === item.id ? "active" : ""}
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => openPage(item.id)}
            >
              <Icon size={22} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default App;
