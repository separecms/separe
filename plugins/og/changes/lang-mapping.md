### Fixed
- **Cards of taxonomy terms.** A card mapping that reads `$lang`, such as a taxonomy's preview title `separe::locale(title, $lang)`, gets the card's language. Such types had no card (`/info` answered `query_parse_error`), and their pages fell back to another share image.
