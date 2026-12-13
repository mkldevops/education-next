/** Texte comparable : sans accents ni casse, « Saïd » et « said » se rejoignent. */
export function foldText(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr')
}

/** Mots de la recherche, déjà repliés ; vide quand la recherche ne porte aucun mot. */
export function searchWords(query: string) {
  return foldText(query).split(/\s+/).filter(Boolean)
}

/**
 * Chaque mot doit figurer dans le prénom ou le nom, accents et casse ignorés : une fiche saisie
 * « Djaé » se retrouve en tapant « djae ».
 */
export function matchesPersonName(
  words: readonly string[],
  person: { name: string; lastname: string }
) {
  const name = foldText(person.name)
  const lastname = foldText(person.lastname)
  return words.every((word) => name.includes(word) || lastname.includes(word))
}

/** `needle` figure dans `haystack`, accents et casse ignorés. */
export function containsFolded(haystack: string, needle: string) {
  return foldText(haystack).includes(foldText(needle))
}
