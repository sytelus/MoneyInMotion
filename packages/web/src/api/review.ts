/** Category suggestions loaded from a file, kept by the server until they are used. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from './client.js';

export interface LoadedSuggestion {
  merchant: string;
  path: string[];
  reason: string;
}

const key = ['category-suggestions'] as const;
const url = '/review/category-suggestions';

export function useLoadedSuggestions() {
  return useQuery({ queryKey: key, queryFn: () => request<LoadedSuggestion[]>(url) });
}

export function useSaveSuggestions() {
  const queryClient = useQueryClient();
  return useMutation({
    /** Adds the suggestions, or drops every loaded one when given `null`. */
    mutationFn: (
      suggestions: LoadedSuggestion[] | null,
    ): Promise<{ added: number; unknown: number } | { cleared: true }> =>
      suggestions
        ? request<{ added: number; unknown: number }>(url, {
            method: 'POST',
            body: JSON.stringify({ suggestions }),
          })
        : request<{ cleared: true }>(url, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}
