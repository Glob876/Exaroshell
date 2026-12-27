'use strict';

const ModCatalog = (() => {
  const modLoaders = ['fabric', 'forge', 'neoforge', 'quilt'];
  const pluginLoaders = {
    paper: ['paper', 'spigot', 'bukkit'],
    papermc: ['paper', 'spigot', 'bukkit'],
    purpur: ['purpur', 'paper', 'spigot', 'bukkit'],
    spigot: ['spigot', 'bukkit'],
  };

  function target(software) {
    const type = software?.type?.toLowerCase();
    const game = software?.version?.split(' (')[0].trim();
    if (!game) return null;
    if (modLoaders.includes(type)) return { directory: 'mods', loaders: [type], game };
    if (Object.hasOwn(pluginLoaders, type)) {
      return { directory: 'plugins', loaders: pluginLoaders[type], game };
    }
    return null;
  }

  function query(filters) {
    return new URLSearchParams(filters).toString();
  }

  function searchPath(text, { loaders, directory, game }, offset) {
    const facets = [
      [directory === 'mods' ? 'project_type:mod' : 'project_type:plugin', ...(directory === 'plugins' ? ['project_type:mod'] : [])],
      loaders.map(loader => 'categories:' + loader),
      ['versions:' + game],
      ['server_side:required', 'server_side:optional'],
    ];
    return '/search?' + query({ query: text, facets: JSON.stringify(facets), limit: 12, offset });
  }

  async function versions(api, project, { game, loaders }) {
    const data = await api('/project/' + encodeURIComponent(project) + '/version?' + query({
      game_versions: JSON.stringify([game]), loaders: JSON.stringify(loaders),
    }));
    if (!Array.isArray(data)) throw new Error('Modrinth вернул некорректный список версий');
    return data.filter(version => isCompatible(version, game, loaders) && jar(version));
  }

  function jar(version) {
    const files = Array.isArray(version?.files) ? version.files : [];
    const jars = files.filter(file => file.filename?.toLowerCase().endsWith('.jar'));
    return jars.find(file => file.primary) ?? jars[0];
  }

  function isCompatible(version, game, loaders) {
    return (version.game_versions ?? []).includes(game) &&
      (version.loaders ?? []).some(loader => loaders.includes(loader));
  }

  async function plan(api, root, settings) {
    const chosen = new Map();
    const byName = new Map();
    const ordered = [];
    const projects = new Map();
    async function visit(version) {
      const existing = chosen.get(version.project_id);
      if (existing === version.id) return;
      if (existing) throw new Error('Несовместимые требования к версиям проекта ' + version.project_id);
      if (chosen.size >= 50) throw new Error('Слишком много зависимостей для одной установки');
      if (!isCompatible(version, settings.game, settings.loaders)) {
        throw new Error('Зависимость несовместима с сервером: ' + version.name);
      }
      let project = projects.get(version.project_id);
      if (!project) {
        project = await api('/project/' + encodeURIComponent(version.project_id));
        projects.set(version.project_id, project);
      }
      if (!['required', 'optional'].includes(project.server_side)) {
        throw new Error('Modrinth не подтверждает поддержку сервера: ' + project.title);
      }
      const file = jar(version);
      if (!file?.hashes?.sha512 || !file.size || file.size > 64 * 1024 * 1024) {
        throw new Error('Нет подходящего JAR до 64 МиБ: ' + version.name);
      }
      if (byName.has(file.filename)) throw new Error('Совпадают имена файлов: ' + file.filename);
      byName.set(file.filename, version.id);
      chosen.set(version.project_id, version.id);
      for (const dependency of version.dependencies ?? []) {
        if (dependency.dependency_type !== 'required') continue;
        let resolved;
        if (dependency.version_id) {
          resolved = await api('/version/' + encodeURIComponent(dependency.version_id));
        } else if (dependency.project_id) {
          const candidates = await versions(api, dependency.project_id, settings);
          resolved = candidates.find(candidate => candidate.id === chosen.get(dependency.project_id))
            ?? candidates.find(candidate => candidate.version_type === 'release') ?? candidates[0];
        }
        if (!resolved) throw new Error('Не удалось подобрать зависимость: ' +
          (dependency.project_id ?? dependency.file_name ?? version.name));
        await visit(resolved);
      }
      ordered.push({ version, file, title: project.title });
    }
    await visit(root);
    for (const { version, title } of ordered) {
      const conflict = (version.dependencies ?? []).find(dep => dep.dependency_type === 'incompatible' &&
        (dep.version_id ? [...chosen.values()].includes(dep.version_id) : chosen.has(dep.project_id)));
      if (conflict) throw new Error('Modrinth указал конфликт зависимостей для ' + title);
    }
    return ordered;
  }

  return { target, searchPath, versions, plan };
})();

if (typeof module !== 'undefined') module.exports = ModCatalog;
