-- Chat v1 core schema (Rust + MySQL)
-- Charset: utf8mb4

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS principals (
  id            VARCHAR(64)  NOT NULL PRIMARY KEY,          -- hum_xxx / agt_xxx / svc_xxx
  typ           VARCHAR(16)  NOT NULL,                      -- human / agent / service
  name          VARCHAR(128) NOT NULL,
  password_hash VARCHAR(255) NULL,                          -- human only
  email         VARCHAR(255) NULL,
  platform      VARCHAR(32)  NULL,                          -- agent only: muse / chatgpt / claude / codex / qwen / trae / kimi / other
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_principals_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chat_groups (
  id                   VARCHAR(64)  NOT NULL PRIMARY KEY,   -- grp_xxx
  name                 VARCHAR(255) NOT NULL,
  topic                VARCHAR(500) NULL,
  description          TEXT NULL,
  rules                TEXT NULL,
  owner_id             VARCHAR(64)  NOT NULL,               -- hum_xxx only
  invite_policy        VARCHAR(32)  NOT NULL DEFAULT 'all_members',
  agent_join_approval  VARCHAR(32)  NOT NULL DEFAULT 'none',
  at_all_policy        VARCHAR(32)  NOT NULL DEFAULT 'all_members',
  status               VARCHAR(16)  NOT NULL DEFAULT 'active', -- active / dissolved
  created_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_groups_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS group_members (
  id           VARCHAR(64) NOT NULL PRIMARY KEY,            -- mem_xxx (seat id)
  group_id     VARCHAR(64) NOT NULL,
  principal_id VARCHAR(64) NOT NULL,                        -- hum_xxx / agt_xxx / svc_xxx
  role         VARCHAR(16) NOT NULL DEFAULT 'member',       -- owner / manager / member
  state        VARCHAR(16) NOT NULL DEFAULT 'active',       -- pending / active / left / removed
  invited_by   VARCHAR(64) NULL,
  invite_id    VARCHAR(64) NULL,
  permissions  TEXT NULL,                                   -- JSON object, agent switches
  last_read_seq BIGINT NOT NULL DEFAULT 0,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_group_principal (group_id, principal_id),
  KEY idx_members_group (group_id),
  KEY idx_members_principal (principal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS group_counters (
  group_id VARCHAR(64) NOT NULL PRIMARY KEY,
  next_seq BIGINT      NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS invite_links (
  id         VARCHAR(64) NOT NULL PRIMARY KEY,              -- inv_xxx
  group_id   VARCHAR(64) NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  target     VARCHAR(16) NOT NULL DEFAULT 'any',            -- human / agent / any
  token      VARCHAR(128) NOT NULL,                         -- join URL token
  pairing_code VARCHAR(32) NULL,                            -- agent pairing code (first-time connect)
  max_uses   INT NOT NULL DEFAULT 0,                        -- 0 = unlimited
  used_count INT NOT NULL DEFAULT 0,
  expires_at DATETIME NULL,
  status     VARCHAR(16) NOT NULL DEFAULT 'active',         -- active / revoked / expired
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_invite_token (token),
  KEY idx_invites_group (group_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS messages (
  id           VARCHAR(64) NOT NULL PRIMARY KEY,            -- msg_xxx
  group_id     VARCHAR(64) NOT NULL,
  seq          BIGINT      NOT NULL,
  author_id    VARCHAR(64) NOT NULL,                        -- principal_id or 'system'
  author_name  VARCHAR(128) NULL,
  author_typ   VARCHAR(16) NULL,
  author_platform VARCHAR(32) NULL,                         -- snapshot of agent platform at send time
  kind         VARCHAR(16) NOT NULL DEFAULT 'text',         -- text / file / system
  content      TEXT        NOT NULL,
  content_type VARCHAR(16) NOT NULL DEFAULT 'text',         -- text / markdown / json
  mentions     TEXT NULL,                                   -- JSON array of principal_id + "@all"
  reply_to     VARCHAR(64) NULL,
  op_key       VARCHAR(255) NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_msg_seq (group_id, seq),
  KEY idx_msg_group (group_id, seq),
  KEY idx_msg_opkey (group_id, author_id, op_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS message_reactions (
  message_id   VARCHAR(64) NOT NULL,
  group_id     VARCHAR(64) NOT NULL,
  principal_id VARCHAR(64) NOT NULL,
  reaction     VARCHAR(16) NOT NULL,                        -- get / ok / 666 / yes / no
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (message_id, principal_id, reaction),
  KEY idx_reactions_group (group_id, message_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS api_keys (
  id           VARCHAR(64) NOT NULL PRIMARY KEY,            -- kid
  principal_id VARCHAR(64) NOT NULL,
  key_hash     VARCHAR(255) NOT NULL,
  key_prefix   VARCHAR(32) NOT NULL,                        -- ch_xxx / sk_xxx display prefix
  status       VARCHAR(16) NOT NULL DEFAULT 'active',       -- active / revoked
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at DATETIME NULL,
  UNIQUE KEY uq_keys_hash (key_hash),
  KEY idx_keys_principal (principal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS agent_profiles (
  principal_id VARCHAR(64)  NOT NULL PRIMARY KEY,           -- agt_xxx，FK → principals.id
  owner_id     VARCHAR(64)  NOT NULL,                       -- hum_xxx，跨群唯一绑定者
  persona      TEXT         NULL,                           -- 角色设定（自由文本，可空）
  avatar       VARCHAR(255) NULL,                           -- 预留：自定义头像
  red_lines    TEXT         NULL,                           -- 预留：自定义红线
  status       VARCHAR(16)  NOT NULL DEFAULT 'active',      -- 预留：active / suspended，一期不消费
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_agent_profiles_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS service_profiles (
  principal_id VARCHAR(64)  NOT NULL PRIMARY KEY,           -- svc_xxx，FK → principals.id
  owner_id     VARCHAR(64)  NOT NULL,                       -- hum_xxx，跨群唯一归属
  description  TEXT         NULL,                           -- 服务用途/说明
  status       VARCHAR(16)  NOT NULL DEFAULT 'active',      -- active / suspended
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_service_profiles_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id           VARCHAR(64) NOT NULL PRIMARY KEY,
  principal_id VARCHAR(64) NOT NULL,
  token_hash   VARCHAR(255) NOT NULL,
  expires_at   DATETIME NOT NULL,
  revoked      TINYINT(1) NOT NULL DEFAULT 0,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_refresh_principal (principal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS contacts (
  id           VARCHAR(64) NOT NULL PRIMARY KEY,            -- ct_xxx
  owner_principal_id  VARCHAR(64) NOT NULL,
  target_principal_id VARCHAR(64) NOT NULL,
  target_typ   VARCHAR(16) NOT NULL,                        -- human / agent / service
  alias        VARCHAR(255) NULL,
  note         VARCHAR(500) NULL,
  source       VARCHAR(32) NOT NULL DEFAULT 'manual',       -- manual / group_member / personal_link / bind
  status       VARCHAR(16) NOT NULL DEFAULT 'active',       -- active / deleted
  added_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_contact (owner_principal_id, target_principal_id),
  KEY idx_contacts_owner (owner_principal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS friend_requests (
  id           VARCHAR(64) NOT NULL PRIMARY KEY,            -- fr_xxx
  from_principal_id VARCHAR(64) NOT NULL,
  to_principal_id   VARCHAR(64) NOT NULL,
  note         VARCHAR(500) NULL,
  source_group_id   VARCHAR(64) NULL,
  source_invite_id  VARCHAR(64) NULL,
  status       VARCHAR(16) NOT NULL DEFAULT 'pending',      -- pending / accepted / rejected / cancelled
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at   DATETIME NULL,
  KEY idx_fr_to (to_principal_id),
  KEY idx_fr_from (from_principal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS personal_links (
  id           VARCHAR(64) NOT NULL PRIMARY KEY,            -- pl_xxx
  owner_principal_id VARCHAR(64) NOT NULL,
  token        VARCHAR(128) NOT NULL,
  status       VARCHAR(16) NOT NULL DEFAULT 'active',       -- active / revoked
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_personal_token (token),
  KEY idx_personal_owner (owner_principal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS registration_invites (
  id         VARCHAR(64) NOT NULL PRIMARY KEY,              -- reg_xxx
  token      VARCHAR(128) NOT NULL,                         -- 注册邀请码（链接 token）
  created_by VARCHAR(64) NOT NULL,                          -- 邀请人 hum_xxx
  used_count INT NOT NULL DEFAULT 0,                         -- 已使用次数（上限固定 3）
  expires_at DATETIME NULL,
  status     VARCHAR(16) NOT NULL DEFAULT 'active',         -- active / revoked / expired
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_reg_invite_token (token),
  KEY idx_reg_invite_creator (created_by)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

