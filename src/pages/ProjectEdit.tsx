import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { getDB } from '../db/db';
import { updateProject, type EditableProjectFields } from '../services/projects';
import { AutoField } from '../components/AutoField';
import { CustomFieldInput } from '../components/CustomFieldInput';
import { setProjectCustomField } from '../services/projects';
import { IconBack } from '../components/Icons';

const FIELDS: { key: keyof EditableProjectFields; label: string; type?: 'date'; multiline?: boolean; placeholder?: string }[] = [
  { key: 'name', label: 'Project name' },
  { key: 'projectNumber', label: 'Project number' },
  { key: 'client', label: 'Client' },
  { key: 'inspector', label: 'Inspector name' },
  { key: 'inspectionDate', label: 'Inspection date', type: 'date' },
  { key: 'structureId', label: 'Structure ID', placeholder: 'e.g. NBI 12345' },
  { key: 'corridor', label: 'Corridor' },
  { key: 'taskOrder', label: 'Task order' },
  { key: 'notes', label: 'General notes', multiline: true },
];

/** Every field autosaves. There is no Save button by design. */
export function ProjectEdit() {
  const { projectId = '' } = useParams();
  const [sp] = useSearchParams();
  const project = useLiveQuery(() => getDB().projects.get(projectId).then((p) => p ?? null), [projectId]);
  if (project === undefined) return null;
  if (!project) return <p className="p-4">Project not found.</p>;
  const projectFields = project.template.fields.filter((f) => f.appliesTo === 'project');
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div className="flex items-center gap-2">
        <Link to={`/projects/${project.id}`} className="btn-ghost -ml-2 px-2" aria-label="Back">
          <IconBack />
        </Link>
        <h1 className="h1">{sp.get('new') ? 'New project' : 'Project details'}</h1>
      </div>
      <p className="muted">Changes save automatically on this device as you type.</p>
      <div className="card grid gap-4 md:grid-cols-2">
        {FIELDS.map((f) => (
          <div key={f.key} className={f.multiline || f.key === 'name' ? 'md:col-span-2' : ''}>
            <AutoField
              key={`${project.id}:${f.key}`}
              dirtyId={`project:${project.id}:${f.key}`}
              label={f.label}
              type={f.type}
              multiline={f.multiline}
              placeholder={f.placeholder}
              autoFocus={f.key === 'name' && !!sp.get('new')}
              initial={String(project[f.key] ?? '')}
              save={(v) => updateProject(project.id, { [f.key]: v })}
            />
          </div>
        ))}
        {projectFields.map((def) => (
          <CustomFieldInput
            key={`${project.id}:${def.id}`}
            def={def}
            ownerKey={`project:${project.id}`}
            value={project.customFields[def.id] ?? null}
            save={(v) => setProjectCustomField(project.id, def.id, v)}
          />
        ))}
      </div>
      <Link to={`/projects/${project.id}`} className="btn-primary w-full">
        Go to photos
      </Link>
    </div>
  );
}
