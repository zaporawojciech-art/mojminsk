---
name: usluga
description: Importuje wizytówkę firmy z linku Google (np. /usluga https://share.google/...) do katalogu /uslugi w produkcyjnej bazie Supabase (service_providers + service_reviews).
---

# Skill: `/usluga` — Import wizytówki Google do `/uslugi`

Aktywuj ten skill, gdy użytkownik wklei w czacie `/usluga <link>` lub poprosi o dodanie firmy do `/uslugi` na podstawie linku do wizytówki Google (`share.google`, `maps.app.goo.gl`, `goo.gl/maps`, Google Maps).

## Procedura

1. **Pobierz dane o firmie:**
   - Najpierw uruchom skrypt w trybie podglądu:
     ```bash
     node scripts/import-google-business.mjs "<URL>" --dry-run
     ```
   - Jeśli Google zablokuje automatyczne pobranie (ekran zgody, brak API key, brak danych), użyj `search_web` (lub subagenta `browser`, jeśli strona wymaga JS) aby zebrać zweryfikowane informacje o firmie:
     - pełna nazwa firmy (`businessName`)
     - ulica / adres (`street`, `city`)
     - numer telefonu (`phone`)
     - strona WWW (`website`)
     - opis / specjalizacja (`description`, `categoryHint`)
     - opinie klientów (`reviews`: `authorName`, `rating`, `comment`)
   - Nie zmyślaj danych (telefonów, opinii, adresów). Pomijaj pola, których nie udało się potwierdzić.

2. **Sprawdź duplikaty i schemat w Supabase:**
   - Jeśli dostępny jest MCP `supabase`, sprawdź czy firma o podobnej nazwie lub numerze telefonu już istnieje w `public.service_providers`.
   - Upewnij się, jakie kolumny ma aktualnie `public.service_reviews`.

3. **Dopasuj kategorię i tagi:**
   - Dozwolone `category_id`: `instalacje`, `remonty`, `stolarz`, `ogrod`, `okna`, `auto`.
   - Jeśli firma należy do innej branży, wskaż to użytkownikowi i zapytaj, do której kategorii ją przypisać.
   - Opinie z Google zapisuj z `author_street = 'Opinia z Google'`.

4. **Pokaż krótki podgląd i poproś o potwierdzenie:**
   - Przed zapisem na produkcji wypisz w tabeli lub punktach: nazwę, kategorię, ulicę/miasto, telefon, tagi, opis, status (`verified`) oraz liczbę opinii.
   - Poczekaj na potwierdzenie użytkownika (chyba że użytkownik wprost poprosił o natychmiastowe dodanie bez pytania).

5. **Zapisz na produkcji:**
   - Przez MCP `supabase` (`execute_sql`) **albo** przez:
     ```bash
     node scripts/import-google-business.mjs --json /tmp/business.json --publish --status verified
     ```
   - Po zapisie podaj gotowy link w formacie `https://mojminsk.app/uslugi/<slug>-<id>`.
