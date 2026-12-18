import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ErrorBoundary,
  formatWebGLErrorMessage,
} from './ErrorBoundary';
import {
  createStadiumScene,
  detectSoftwareGl,
  isWebGLAvailable,
} from '../three/StadiumScene';

test('formatWebGLErrorMessage classifies WebGL/GPU context errors cleanly', () => {
  const info = formatWebGLErrorMessage(
    new Error('Error creating WebGL context.')
  );
  assert.equal(info.headline, 'WebGL 3D Graphics Unavailable');
  assert.equal(info.detail, 'Error creating WebGL context.');
  assert.match(info.guidance, /hardware acceleration/i);
});

test('formatWebGLErrorMessage handles non-WebGL errors and unknown throwables without throwing', () => {
  const generic = formatWebGLErrorMessage(new Error('Unexpected layout failure'));
  assert.equal(generic.headline, '3D Stadium Renderer Failed to Start');
  assert.equal(generic.detail, 'Unexpected layout failure');

  const fallback = formatWebGLErrorMessage(null);
  assert.equal(fallback.detail, 'Unknown graphics initialization error.');

  const emptyString = formatWebGLErrorMessage('   ');
  assert.equal(emptyString.detail, 'WebGL context could not be created.');
});

test('ErrorBoundary.getDerivedStateFromError returns error boundary state for Error and non-Error inputs', () => {
  const fromErr = ErrorBoundary.getDerivedStateFromError(
    new Error('Render crash in HUD')
  );
  assert.deepEqual(fromErr, {
    hasError: true,
    errorMessage: 'Render crash in HUD',
  });

  const fromStr = ErrorBoundary.getDerivedStateFromError('Chunk load failure');
  assert.deepEqual(fromStr, {
    hasError: true,
    errorMessage: 'Chunk load failure',
  });
});

test('isWebGLAvailable, detectSoftwareGl, and createStadiumScene fail safely without WebGL support', () => {
  assert.equal(isWebGLAvailable(), false);
  assert.equal(detectSoftwareGl(), true);

  const originalDocument = globalThis.document;
  try {
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => ({
        getContext: () => {
          throw new Error('GPU context blocked by policy');
        },
      }),
    };
    assert.equal(isWebGLAvailable(), false);
    assert.equal(detectSoftwareGl(), true);
    assert.throws(
      () => createStadiumScene({} as HTMLElement),
      /WebGL context could not be initialized/i
    );
  } finally {
    if (originalDocument === undefined) {
      delete (globalThis as unknown as { document?: unknown }).document;
    } else {
      globalThis.document = originalDocument;
    }
  }
});

test('App root uses ErrorBoundary and wraps WebGL initialization in try/catch', () => {
  const mainSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/main.tsx'),
    'utf8'
  );
  assert.match(mainSrc, /<ErrorBoundary>/);

  const appSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/App.tsx'),
    'utf8'
  );
  assert.match(appSrc, /try\s*\{\s*sceneCtrl\s*=\s*createStadiumScene\(/);
  assert.match(appSrc, /<WebGLFallbackCard/);
});
