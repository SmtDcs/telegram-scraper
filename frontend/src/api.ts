export interface OverviewData {
  stats: {
    accounts_count: number;
    connected_accounts: number;
    chats_count: number;
    live_chats_count: number;
    messages_count: number;
    users_count: number;
    media_count: number;
    media_bytes: number;
    unread_alerts: number;
    running_jobs: number;
    deleted_messages: number;
    tracked_edits: number;
  };
  live: {
    active: boolean;
    attached_accounts: number;
    listen_all_chats: boolean;
  };
  recent_alerts: AlertItem[];
  recent_jobs: JobItem[];
  volume_by_day: { day: string; count: number; views: number }[];
  top_chats: { id: number; title: string; username: string; chat_type: string; count: number; total_views: number }[];
  top_hashtags: { value: string; count: number }[];
  top_domains: { value: string; count: number }[];
}

export interface AccountItem {
  id: number;
  name: string;
  api_id: number;
  api_hash_masked: string;
  phone: string;
  username: string;
  user_id?: number;
  first_name: string;
  proxy_url: string;
  status: string;
  flood_wait_until?: string | null;
  last_error: string;
  is_default: number;
}

export interface DialogItem {
  id: number;
  title: string;
  username: string;
  chat_type: string;
  participants_count?: number;
  unread_count: number;
  is_pinned: boolean;
  is_forum: boolean;
  is_verified: boolean;
  account_id: number;
}

export interface ChatItem {
  id: number;
  username: string;
  title: string;
  chat_type: string;
  description: string;
  participants_count?: number;
  online_count?: number;
  linked_chat_id?: number;
  is_forum: number;
  is_verified: number;
  is_scam: number;
  slowmode_seconds: number;
  invite_link: string;
  account_id?: number;
  monitor_live: number;
  last_scraped_msg_id: number;
  min_scraped_msg_id?: number;
  last_scraped_at?: string;
  message_count: number;
  scraped_members_count: number;
  media_count: number;
}

export interface MessageItem {
  chat_id: number;
  chat_title?: string;
  chat_username?: string;
  msg_id: number;
  date: string;
  edit_date?: string;
  sender_id?: number;
  sender_username: string;
  sender_name: string;
  post_author: string;
  text: string;
  views: number;
  forwards: number;
  replies_count: number;
  reply_to_msg_id?: number;
  reply_to_top_id?: number;
  topic_id?: number;
  reactions_json: string;
  poll_json: string;
  geo_json?: string;
  contact_json?: string;
  fwd_from_name: string;
  has_media: number;
  media_type: string;
  media_id?: number;
  media_local_path?: string;
  media_file_name?: string;
  media_mime_type?: string;
  media_file_size?: number;
  media_remote_url?: string;
  is_pinned: number;
  is_deleted: number;
  deleted_at?: string;
  ai_category: string;
  ai_sentiment: string;
  ai_summary: string;
  ai_tags_json: string;
  ai_importance?: number;
  ocr_text?: string;
  transcript_text?: string;
  translated_text?: string;
  translated_lang?: string;
  detected_lang?: string;
  hybrid_score?: number;
  match_mode?: string;
  permalink: string;
  edits_count?: number;
}

export interface MediaItem {
  id: number;
  chat_id: number;
  chat_title?: string;
  msg_id: number;
  media_type: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  local_path: string;
  remote_url: string;
  downloaded: number;
  msg_date?: string;
  msg_text?: string;
  permalink?: string;
}

export interface UserItem {
  id: number;
  username: string;
  first_name: string;
  last_name: string;
  phone: string;
  bio: string;
  is_bot: number;
  is_verified: number;
  is_scam: number;
  is_premium: number;
  status_type: string;
  last_seen: string;
  chats_count: number;
  chat_titles?: string;
  roles?: string;
  message_count: number;
}

export interface AlertRuleItem {
  id: number;
  name: string;
  enabled: number;
  chat_ids_json: string;
  keywords_json: string;
  regex_pattern: string;
  sender_filter: string;
  media_only: number;
  min_views: number;
  webhook_url: string;
  webhook_format: string;
  forward_to_chat: string;
  notify_ui: number;
}

export interface AlertItem {
  id: number;
  rule_id?: number;
  rule_name: string;
  chat_id: number;
  chat_title: string;
  msg_id: number;
  matched_term: string;
  excerpt: string;
  permalink: string;
  webhook_status: string;
  is_read: number;
  created_at: string;
}

export interface JobItem {
  id: number;
  job_type: string;
  status: string;
  chat_id?: number;
  chat_title: string;
  progress_current: number;
  progress_total: number;
  items_saved: number;
  media_downloaded: number;
  errors_count: number;
  message: string;
  result_json: string;
  started_at?: string;
  finished_at?: string;
  created_at: string;
}

export interface ScheduleItem {
  id: number;
  name: string;
  enabled: number;
  job_type: string;
  chat_id?: number;
  chat_title?: string;
  cron_expr: string;
  params_json: string;
  last_run_at?: string;
  next_run_at?: string;
}

export interface ExportFileItem {
  file_name: string;
  size_bytes: number;
  format: string;
  modified_at: string;
}

export interface AiReportItem {
  id: number;
  report_type: string;
  chat_id?: number;
  chat_title?: string;
  title: string;
  prompt: string;
  provider: string;
  model: string;
  content: string;
  created_at: string;
}

export const API_TOKEN_STORAGE_KEY = "tgscrape_api_token";
export const AUTH_REQUIRED_EVENT = "tgscrape:auth-required";

export function getApiToken(): string {
  try {
    return (localStorage.getItem(API_TOKEN_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setApiToken(token: string): void {
  try {
    const cleaned = token.trim();
    if (cleaned) {
      localStorage.setItem(API_TOKEN_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(API_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearApiToken(): void {
  try {
    localStorage.removeItem(API_TOKEN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function authUrl(path: string): string {
  const token = getApiToken();
  if (!token) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}token=${encodeURIComponent(token)}`;
}

/** Error thrown by apiFetch; `code` is set when the server sends a machine-readable reason. */
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getApiToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options?.headers as Record<string, string> | undefined),
  };
  if (token && !headers["Authorization"]) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT));
  }

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code: string | undefined;
    try {
      const data = await res.json();
      const detail = data.detail;
      if (detail && typeof detail === "object" && !Array.isArray(detail)) {
        msg = detail.message || msg;
        code = detail.code;
      } else if (Array.isArray(detail)) {
        // FastAPI validation errors: [{loc, msg}, ...]
        msg = detail.map((d: any) => d?.msg).filter(Boolean).join("; ") || msg;
      } else {
        msg = detail || data.message || msg;
      }
    } catch {
      msg = (await res.text().catch(() => "")) || msg;
    }
    throw new ApiError(msg, res.status, code);
  }
  return res.json() as Promise<T>;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("tr-TR", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export interface InspectResult {
  target?: string;
  username: string;
  title: string;
  description: string;
  extra?: string;
  kind: "public_channel" | "public_group" | "channel_no_preview" | "user_or_bot" | "not_found" | string;
  members_count?: number | null;
  online_count?: number | null;
  web_preview_available: boolean;
  requires_mtproto: boolean;
  explanation: string;
}

export interface SetupInfo {
  project_root: string;
  telegram_app?: { configured: boolean; api_id: number | null; source: "saved" | "env" | null };
  gemini_key_set?: boolean;
  checklist: {
    has_chats: boolean;
    has_messages: boolean;
    has_accounts: boolean;
    has_ai_key: boolean;
  };
  mcp_configs: {
    claude_code_cli: string;
    mcp_json: Record<string, unknown>;
    uvx_zero_clone: Record<string, unknown>;
  };
}

export interface SimilarRecommendation {
  id: number;
  title: string;
  username: string;
  participants_count?: number | null;
  is_verified?: boolean;
  source_chat_id?: number;
  source_title?: string;
  hop?: number;
}

export interface ChannelEdgeItem {
  id: number;
  source_chat_id: number;
  source_name?: string;
  target_username?: string;
  target_title?: string;
  target_chat_id?: number | null;
  edge_type: string;
  weight: number;
  discovered_at?: string;
}

export interface StoryItem {
  chat_id: number;
  story_id: number;
  date?: string;
  expire_date?: string;
  caption?: string;
  media_type?: string;
  local_path?: string;
  views?: number;
  forwards?: number;
  is_pinned?: number;
  chat_title?: string;
  chat_username?: string;
}

export interface BiMetricItem {
  chat_id: number;
  title: string;
  username?: string;
  chat_type?: string;
  participants_count?: number;
  total_posts: number;
  posts_per_day: number;
  avg_views: number;
  avg_forwards: number;
  avg_replies: number;
  avg_reactions: number;
  er_percent: number;
  err_percent?: number | null;
}

export interface BroadcastStatsResult {
  chat_id: number;
  native_stats_available: boolean;
  reason?: string;
  followers?: { current?: number; previous?: number };
  views_per_post?: { current?: number; previous?: number };
  shares_per_post?: { current?: number; previous?: number };
  reactions_per_post?: { current?: number; previous?: number };
  bi_metrics?: BiMetricItem | null;
}
