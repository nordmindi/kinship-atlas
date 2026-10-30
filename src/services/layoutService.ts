import type { Node } from '@xyflow/react';
import { supabase } from '@/integrations/supabase/client';
import { canPersistTreeLayout, isLayoutExpired, layoutStorageKey } from './layoutPersistence';

export { canPersistTreeLayout };

export interface LayoutState {
  nodePositions: Record<string, { x: number; y: number }>;
  lastUpdated: string;
  userId: string;
}

/** `ready` means the signed-in user was known. `layout` is null when they have no saved arrangement. */
export type LayoutLoadResult =
  | { status: 'ready'; layout: LayoutState | null }
  | { status: 'unavailable' };

const LEGACY_STORAGE_KEY = 'kinship-atlas-family-tree-layout';

class LayoutService {
  private async getCurrentUserId(): Promise<string | null> {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      return user?.id || null;
    } catch (error) {
      console.error('Failed to get current user:', error);
      return null;
    }
  }

  private readLocal(userId: string): LayoutState | null {
    const key = layoutStorageKey(userId);
    const saved = localStorage.getItem(key);
    if (!saved) return null;

    try {
      const layoutState = JSON.parse(saved) as LayoutState;
      if (layoutState.userId !== userId || isLayoutExpired(layoutState.lastUpdated)) {
        localStorage.removeItem(key);
        return null;
      }
      return layoutState;
    } catch (error) {
      console.error('Failed to read layout from localStorage:', error);
      localStorage.removeItem(key);
      return null;
    }
  }

  private writeLocal(layoutState: LayoutState): void {
    localStorage.setItem(layoutStorageKey(layoutState.userId), JSON.stringify(layoutState));
  }

  /**
   * Save positions for a known user. Does nothing when the user id is missing,
   * so an anonymous automatic layout cannot replace a stored arrangement.
   */
  async saveLayout(nodes: Node[], userId?: string): Promise<void> {
    try {
      const currentUserId = userId || await this.getCurrentUserId();
      if (!currentUserId) return;

      const nodePositions: Record<string, { x: number; y: number }> = {};
      nodes.forEach(node => {
        nodePositions[node.id] = {
          x: node.position.x,
          y: node.position.y
        };
      });

      const layoutState: LayoutState = {
        nodePositions,
        lastUpdated: new Date().toISOString(),
        userId: currentUserId
      };

      try {
        const { error: dbError } = await supabase
          .from('user_tree_layouts' as any)
          .upsert({
            user_id: currentUserId,
            node_positions: nodePositions,
            updated_at: layoutState.lastUpdated
          }, {
            onConflict: 'user_id'
          });

        if (dbError) {
          console.warn('Failed to save layout to database, keeping a browser copy:', dbError);
        }
      } catch (dbError) {
        console.warn('Database save failed, keeping a browser copy:', dbError);
      }

      this.writeLocal(layoutState);
    } catch (error) {
      console.error('Failed to save layout state:', error);
    }
  }

  /**
   * Load the signed-in user's layout.
   * A database failure with no browser copy is `unavailable`, not an empty layout,
   * so the caller must not write the automatic positions over the server row.
   * An expired browser copy is removed and does not delete the database row.
   */
  async loadLayoutForUser(userId: string | null): Promise<LayoutLoadResult> {
    if (!userId) return { status: 'unavailable' };

    try {
      const { data, error: dbError } = await supabase
        .from('user_tree_layouts' as any)
        .select('node_positions, updated_at')
        .eq('user_id', userId)
        .single();

      if (!dbError && data) {
        const layoutData = data as unknown as { node_positions: Record<string, { x: number; y: number }>; updated_at: string | null };
        const layoutState: LayoutState = {
          nodePositions: layoutData.node_positions,
          lastUpdated: layoutData.updated_at || new Date().toISOString(),
          userId
        };
        this.writeLocal(layoutState);
        return { status: 'ready', layout: layoutState };
      }

      if (dbError && dbError.code !== 'PGRST116') {
        console.warn('Database load failed, using this user\'s browser copy:', dbError);
        const localLayout = this.readLocal(userId);
        return localLayout
          ? { status: 'ready', layout: localLayout }
          : { status: 'unavailable' };
      }
    } catch (dbError) {
      console.warn('Database load failed, using this user\'s browser copy:', dbError);
      const localLayout = this.readLocal(userId);
      return localLayout
        ? { status: 'ready', layout: localLayout }
        : { status: 'unavailable' };
    }

    return { status: 'ready', layout: this.readLocal(userId) };
  }

  async loadLayout(userId?: string): Promise<LayoutState | null> {
    const currentUserId = userId || await this.getCurrentUserId();
    const result = await this.loadLayoutForUser(currentUserId);
    return result.status === 'ready' ? result.layout : null;
  }

  async applyLayoutToNodes(nodes: Node[], userId?: string): Promise<Node[]> {
    const currentUserId = userId || await this.getCurrentUserId();
    const result = await this.loadLayoutForUser(currentUserId);
    if (result.status !== 'ready' || !result.layout) return nodes;

    return nodes.map(node => {
      const savedPosition = result.layout?.nodePositions[node.id];
      if (savedPosition) {
        return { ...node, position: savedPosition };
      }
      return node;
    });
  }

  async clearLayout(userId?: string): Promise<void> {
    try {
      const currentUserId = userId || await this.getCurrentUserId();
      if (currentUserId) {
        try {
          const { error: dbError } = await supabase
            .from('user_tree_layouts' as any)
            .delete()
            .eq('user_id', currentUserId);

          if (dbError) {
            console.warn('Failed to clear layout from database:', dbError);
          }
        } catch (dbError) {
          console.warn('Database clear failed:', dbError);
        }
        localStorage.removeItem(layoutStorageKey(currentUserId));
      }

      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch (error) {
      console.error('Failed to clear layout state:', error);
    }
  }

  async hasSavedLayout(userId?: string): Promise<boolean> {
    try {
      const currentUserId = userId || await this.getCurrentUserId();
      if (!currentUserId) return false;

      try {
        const { data, error } = await supabase
          .from('user_tree_layouts' as any)
          .select('id')
          .eq('user_id', currentUserId)
          .single();

        if (!error && data) return true;
      } catch {
        // Fall through to this user's browser copy.
      }

      return this.readLocal(currentUserId) !== null;
    } catch {
      return false;
    }
  }

  async getLayoutInfo(userId?: string): Promise<{ lastUpdated: string; nodeCount: number } | null> {
    const savedLayout = await this.loadLayout(userId);
    if (!savedLayout) return null;

    return {
      lastUpdated: savedLayout.lastUpdated,
      nodeCount: Object.keys(savedLayout.nodePositions).length
    };
  }

  async clearAllLayoutData(): Promise<void> {
    try {
      await this.clearLayout();

      const keysToRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('kinship-atlas-')) {
          keysToRemove.push(key);
        }
      }

      keysToRemove.forEach(key => localStorage.removeItem(key));
    } catch (error) {
      console.error('Failed to clear layout data:', error);
    }
  }
}

export const layoutService = new LayoutService();
