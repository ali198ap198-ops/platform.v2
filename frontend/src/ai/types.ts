// The AI assistant and the knowledge base (backend/app/conversations,
// backend/app/services/knowledge).

export type Message = {
  id: string;
  role: string;
  content: string;
  created_at: string;
};

export type Conversation = {
  id: string;
  title: string;
  created_at: string;
  messages: Message[];
};

export type KnowledgeDocument = {
  id: string;
  filename: string;
  status: "uploaded" | "processing" | "processed" | "failed";
  created_at: string;
};
