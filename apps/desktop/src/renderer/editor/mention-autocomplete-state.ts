import type { MentionAutocompleteResponse, MentionSuggestionItem } from '@sunrise/shared';

export interface MentionAutocompleteState {
  readonly isOpen: boolean;
  readonly query: string;
  readonly activeIndex: number;
  readonly results: MentionAutocompleteResponse | null;
}

export interface MentionAutocompleteController {
  readonly getState: () => MentionAutocompleteState;
  readonly open: (query: string) => MentionAutocompleteState;
  readonly setResults: (response: MentionAutocompleteResponse) => MentionAutocompleteState;
  readonly moveSelection: (delta: number) => MentionAutocompleteState;
  readonly getActiveItem: () => MentionSuggestionItem | null;
  readonly close: () => MentionAutocompleteState;
}

export function flattenMentionSuggestions(
  response: MentionAutocompleteResponse | null,
): MentionSuggestionItem[] {
  if (!response) {
    return [];
  }
  return [...response.references, ...response.files, ...response.literature];
}

export function createMentionAutocompleteController(): MentionAutocompleteController {
  let state: MentionAutocompleteState = {
    isOpen: false,
    query: '',
    activeIndex: 0,
    results: null,
  };

  return {
    getState: () => state,

    open: (query: string) => {
      state = {
        ...state,
        isOpen: true,
        query,
        activeIndex: 0,
      };
      return state;
    },

    setResults: (response: MentionAutocompleteResponse) => {
      const items = flattenMentionSuggestions(response);
      const boundedIndex = items.length === 0 ? 0 : Math.min(state.activeIndex, items.length - 1);
      state = {
        ...state,
        query: response.query,
        results: response,
        activeIndex: boundedIndex,
      };
      return state;
    },

    moveSelection: (delta: number) => {
      const total = flattenMentionSuggestions(state.results).length;
      if (total === 0) {
        state = { ...state, activeIndex: 0 };
        return state;
      }
      const nextIndex = (((state.activeIndex + delta) % total) + total) % total;
      state = { ...state, activeIndex: nextIndex };
      return state;
    },

    getActiveItem: () => {
      const items = flattenMentionSuggestions(state.results);
      return items[state.activeIndex] ?? null;
    },

    close: () => {
      state = {
        isOpen: false,
        query: '',
        activeIndex: 0,
        results: null,
      };
      return state;
    },
  };
}
