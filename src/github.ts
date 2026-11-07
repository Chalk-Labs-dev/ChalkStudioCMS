import { Env } from './types';

/**
 * Non-blocking GitHub backup repository mirror engine.
 * Synchronizes R2 flat-file markdown documents to GitHub REST API.
 * Uses 100% web-standard APIs (fetch, TextEncoder, btoa) with zero Node.js native calls.
 */
export async function mirrorToGitHub(
  env: Env | undefined,
  filePath: string,
  content: string | null,
  commitMessage?: string
): Promise<boolean> {
  if (!env?.GITHUB_TOKEN || !env?.GITHUB_REPO) {
    return false;
  }

  const parts = env.GITHUB_REPO.split('/');
  if (parts.length !== 2) {
    return false;
  }

  const [owner, repo] = parts;
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;
  const headers: Record<string, string> = {
    'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
    'User-Agent': 'The-Chalkboard-Worker',
    'Accept': 'application/vnd.github+json',
  };

  try {
    // Check if the file already exists on GitHub to obtain its blob SHA
    let existingSha: string | undefined;
    const getRes = await fetch(url, { headers });
    if (getRes.ok) {
      const data = (await getRes.json()) as { sha?: string };
      existingSha = data.sha;
    } else if (getRes.status !== 404) {
      console.error(`GitHub API error checking ${filePath}: HTTP ${getRes.status}`);
      return false;
    }

    if (content === null) {
      // Deletion request
      if (!existingSha) {
        return true; // File already does not exist on remote (confirmed by 404)
      }

      const delRes = await fetch(url, {
        method: 'DELETE',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: commitMessage || `Delete ${filePath} [The Chalkboard Archive]`,
          sha: existingSha,
        }),
      });

      return delRes.ok;
    } else {
      // Create or Update request
      const bytes = new TextEncoder().encode(content);
      let binary = '';
      const chunkSize = 8192;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
        binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
      }
      const base64Content = btoa(binary);

      const putRes = await fetch(url, {
        method: 'PUT',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: commitMessage || `Sync ${filePath} [The Chalkboard Archive]`,
          content: base64Content,
          ...(existingSha ? { sha: existingSha } : {}),
        }),
      });

      return putRes.ok;
    }
  } catch (err) {
    console.error(`Failed to mirror ${filePath} to GitHub repository:`, err);
    return false;
  }
}
