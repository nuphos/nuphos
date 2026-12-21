import { useCallback, useRef, useState } from 'react'

export function useComposerFiles() {
  const [filePaths, renderFilePaths] = useState<string[]>([])
  // Image chips change the DOM immediately. A send or a second paste in the
  // same batch must see the paths that belong to those chips.
  const pathsRef = useRef(filePaths)
  const setFilePaths = useCallback((update: React.SetStateAction<string[]>) => {
    pathsRef.current = typeof update === 'function' ? update(pathsRef.current) : update
    renderFilePaths(pathsRef.current)
  }, [])

  return { filePaths, readFilePaths: () => pathsRef.current, setFilePaths }
}
