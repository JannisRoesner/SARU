-- Natürliche Sortierung für Titel: Zahlenfolgen werden als Zahlen verglichen,
-- damit „2.8 …“ vor „28.4 …“ steht und „Kapitel 10“ nach „Kapitel 9“.
CREATE COLLATION IF NOT EXISTS "natuerlich" (provider = icu, locale = 'de-u-kn-true');
