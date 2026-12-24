-- MILIONARI BATTLE ROYALE: progreso de jugadores y códigos de premio del ranking semanal.
create table if not exists milionari_battle_progreso (
  quien text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists milionari_battle_codigos (
  code text primary key,
  entregado_at timestamptz,
  quien text,
  semana date,
  puesto int
);
-- Un solo código por jugador y por semana.
create unique index if not exists milionari_battle_codigos_semana_quien on milionari_battle_codigos (semana, quien) where quien is not null;
alter table milionari_battle_progreso enable row level security;
alter table milionari_battle_codigos enable row level security;
